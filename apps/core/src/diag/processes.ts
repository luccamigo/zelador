// Processos do servidor, como um top: CPU medida no último segundo, RAM, dono (container ou serviço)
// e encerrar um processo com confirmação. Lê o /proc do host direto; nada de ps com colunas frágeis.
import type { ProcessInfo, ProcessList } from '@capataz/shared'
import { ApiFailure } from '../errors.js'
import { LIFELINE } from '../os/service.js'
import { cgroupOwner, sections, type HostRunner } from './runner.js'

const LIST_SCRIPT = String.raw`
echo "TCK|$(getconf CLK_TCK)"
echo "PAGE|$(getconf PAGESIZE)"
echo "CPUS|$(nproc)"
awk '/^MemTotal/ {print "MEM|" $2}' /proc/meminfo
awk '/^btime/ {print "BTIME|" $2}' /proc/stat
cat /proc/[0-9]*/stat 2>/dev/null | sed 's/^/A|/'
sleep 1
cat /proc/[0-9]*/stat 2>/dev/null | sed 's/^/B|/'
ls -ln /proc 2>/dev/null | awk '$NF ~ /^[0-9]+$/ {print "U|" $NF "|" $3}'
awk -F: '{print "P|" $3 "|" $1}' /etc/passwd
grep -H '' /proc/[0-9]*/cgroup 2>/dev/null | sed -n 's#^/proc/\([0-9]*\)/cgroup:0::#G|\1|#p'
grep -a -H '' /proc/[0-9]*/cmdline 2>/dev/null | tr '\000' ' ' | sed -n 's#^/proc/\([0-9]*\)/cmdline:#C|\1|#p' | cut -c1-420
`

const ONE_SCRIPT = String.raw`
[ -r "/proc/$1/stat" ] || { echo "GONE|1"; exit 0; }
echo "A|$(cat "/proc/$1/stat")"
echo "G|$1|$(head -1 "/proc/$1/cgroup" | sed 's/^0:://')"
echo "C|$1|$(tr '\000' ' ' < "/proc/$1/cmdline" | cut -c1-400)"
echo "U|$1|$(stat -c %u "/proc/$1")"
awk -F: '{print "P|" $3 "|" $1}' /etc/passwd
awk '/^btime/ {print "BTIME|" $2}' /proc/stat
echo "TCK|$(getconf CLK_TCK)"
`

/**
 * Confere que o pid ainda é o mesmo processo (marca de início do kernel) antes de mandar o sinal:
 * entre a tela e o clique, o pid pode ter sido reaproveitado por outro programa.
 */
const KILL_SCRIPT = String.raw`
cur=$(sed 's/.*) //' "/proc/$1/stat" 2>/dev/null | cut -d' ' -f20)
[ "$cur" = "$2" ] || { echo "RESULT|gone-before"; exit 0; }
kill -s "$3" "$1" 2>&1 || exit 1
for i in 1 2 3 4 5 6; do
  cur=$(sed 's/.*) //' "/proc/$1/stat" 2>/dev/null | cut -d' ' -f20)
  [ "$cur" = "$2" ] || { echo "RESULT|gone"; exit 0; }
  sleep 0.5
done
echo "RESULT|alive"
`

type Stat = { pid: number; name: string; state: string; ppid: number; ticks: number; start: number; rssPages: number }

/** "123 (nome com espaço) S 1 …": o nome pode ter espaço e parênteses; o resto vem depois do último ")". */
export function parseStat(line: string): Stat | null {
  const open = line.indexOf('(')
  const close = line.lastIndexOf(')')
  if (open < 0 || close < open) return null
  const pid = Number(line.slice(0, open).trim())
  const rest = line.slice(close + 2).split(' ')
  if (!Number.isFinite(pid) || rest.length < 22) return null
  return {
    pid,
    name: line.slice(open + 1, close),
    state: rest[0]!,
    ppid: Number(rest[1]),
    ticks: Number(rest[11]) + Number(rest[12]),
    start: Number(rest[19]),
    rssPages: Number(rest[21]),
  }
}

const PROTECTED_NAMES = new Set(['systemd', 'dockerd', 'containerd', 'tailscaled', 'sshd', 'sshd-session', 'systemd-journal', 'systemd-logind', 'dbus-daemon'])

export type ContainerRef = { id: string; name: string }

export function buildList(output: string, containers: ContainerRef[], showArgs: boolean, now = Date.now()): ProcessList {
  const s = sections(output)
  const one = (k: string) => Number(s.get(k)?.[0] ?? 0)
  const tck = one('TCK') || 100
  const page = one('PAGE') || 4096
  const cpus = one('CPUS') || 1
  const memTotal = one('MEM') * 1024
  const btime = one('BTIME')
  const before = new Map<number, Stat>()
  for (const l of s.get('A') ?? []) {
    const st = parseStat(l)
    if (st) before.set(st.pid, st)
  }
  const uidOf = new Map((s.get('U') ?? []).map((l) => l.split('|') as [string, string]).map(([p, u]) => [Number(p), u]))
  const users = new Map((s.get('P') ?? []).map((l) => l.split('|') as [string, string]))
  const cgroup = new Map((s.get('G') ?? []).map((l) => [Number(l.slice(0, l.indexOf('|'))), l.slice(l.indexOf('|') + 1)]))
  const cmd = new Map((s.get('C') ?? []).map((l) => [Number(l.slice(0, l.indexOf('|'))), l.slice(l.indexOf('|') + 1).trim()]))
  const list: ProcessInfo[] = []
  for (const l of s.get('B') ?? []) {
    const st = parseStat(l)
    if (!st) continue
    const prev = before.get(st.pid)
    const dt = prev && prev.start === st.start ? Math.max(0, st.ticks - prev.ticks) : 0
    const kernel = st.pid === 2 || st.ppid === 2
    const own = kernel ? null : cgroupOwner(cgroup.get(st.pid) ?? '')
    const container = own?.kind === 'container' ? containers.find((c) => c.id.startsWith(own.name) || own.name.startsWith(c.id)) : undefined
    const owner: ProcessInfo['owner'] = kernel
      ? { kind: 'kernel', name: 'kernel' }
      : own?.kind === 'container'
        ? { kind: 'container', name: container?.name ?? own.name.slice(0, 12) }
        : own?.kind === 'service'
          ? { kind: 'service', name: own.name }
          : { kind: 'other', name: own?.name ?? '' }
    const uid = uidOf.get(st.pid)
    const rss = st.rssPages * page
    list.push({
      pid: st.pid,
      ppid: st.ppid,
      user: uid === undefined ? '?' : (users.get(uid) ?? uid),
      cpu: Math.round((dt / tck) * 1000) / 10,
      mem: memTotal ? Math.round((rss / memTotal) * 1000) / 10 : 0,
      rssBytes: rss,
      startedAt: btime ? Math.round((btime + st.start / tck) * 1000) : 0,
      start: st.start,
      state: st.state,
      name: st.name,
      args: showArgs ? cmd.get(st.pid) || null : null,
      owner,
      protected: isProtected(st.pid, st.name, owner),
    })
  }
  list.sort((a, b) => b.cpu - a.cpu || b.rssBytes - a.rssBytes)
  return { at: now, cpus, memTotalBytes: memTotal, total: list.length, processes: list.slice(0, 150) }
}

export function isProtected(pid: number, name: string, owner: ProcessInfo['owner']) {
  if (pid <= 2 || owner.kind === 'kernel') return true
  if (PROTECTED_NAMES.has(name)) return true
  if (owner.kind === 'service' && LIFELINE.has(owner.name)) return true
  // O próprio Capataz (core, proxy do Docker, Caddy): matar seria tirar o painel do ar.
  if (owner.kind === 'container' && /^capataz[-_]/.test(owner.name)) return true
  return false
}

export class ProcessService {
  constructor(private readonly runner: HostRunner) {}

  private async containers(): Promise<ContainerRef[]> {
    return (await this.runner.host.listContainers(true)).map((c) => ({ id: c.id, name: c.name }))
  }

  async list(showArgs: boolean): Promise<ProcessList> {
    const r = await this.runner.run('proc-list', LIST_SCRIPT, [], 30_000)
    if (!r.output.includes('B|')) throw new ApiFailure('internal', `não consegui ler os processos: ${r.output.slice(-300)}`)
    return buildList(r.output, await this.containers(), showArgs)
  }

  /** Um processo só (para a confirmação e para conferir antes de encerrar). null se já terminou. */
  async one(pid: number): Promise<ProcessInfo | null> {
    const r = await this.runner.run('proc-one', ONE_SCRIPT, [String(pid)])
    if (r.output.includes('GONE|')) return null
    const out = r.output.replace(/^A\|/m, 'B|') // o mesmo parser, com uma amostra só (CPU 0)
    const list = buildList(out, await this.containers(), true)
    return list.processes.find((p) => p.pid === pid) ?? null
  }

  async kill(pid: number, start: number, signal: 'TERM' | 'KILL') {
    const p = await this.one(pid)
    if (!p || p.start !== start) throw new ApiFailure('conflict', `o processo ${pid} já terminou (ou o número agora é de outro programa)`)
    if (p.protected) throw new ApiFailure('forbidden', `${p.name} (${pid}) mantém o servidor, o acesso ou o painel no ar: encerrar pelo painel não é permitido`)
    const r = await this.runner.run('proc-kill', KILL_SCRIPT, [String(pid), String(start), signal], 30_000)
    const result = /RESULT\|(\S+)/.exec(r.output)?.[1]
    if (r.code !== 0 || !result) throw new ApiFailure('conflict', `não consegui enviar o sinal: ${r.output.slice(-300)}`)
    return { pid, gone: result !== 'alive' }
  }
}
