// Sistema operacional do servidor: versão, atualizações do apt, reinício e serviços do systemd.
// Tudo roda no próprio host por um auxiliar privilegiado (nsenter), com scripts fixos daqui
// e argumentos validados, passados como $1, $2… (nunca colados no texto do script).
import { OsJob, OsStatus, type OsPackage, type SystemService } from '@capataz/shared'
import type { Db } from '../db.js'
import type { HostAdapter } from '../docker/host.js'
import { ApiFailure } from '../errors.js'
import { TASK_IMAGE } from '../snapshots/service.js'
import { parseSize } from '../diag/diagnosis.js'

/** Parar ou desligar corta o acesso ao servidor (SSH, Tailscale, rede) ou derruba o painel (Docker). */
export const LIFELINE = new Set([
  'docker.service',
  'containerd.service',
  'tailscaled.service',
  'ssh.service',
  'sshd.service',
  'systemd-networkd.service',
  'NetworkManager.service',
  'networking.service',
  'systemd-resolved.service',
  'dbus.service',
  'dbus-broker.service',
  'systemd-journald.service',
  'systemd-logind.service',
  'systemd-udevd.service',
])
/** Ações nestes reiniciam o Docker: todos os containers, inclusive o painel, caem por alguns segundos. */
export const DOCKER_UNITS = new Set(['docker.service', 'containerd.service'])
const CRITICAL_EXTRA = new Set(['cron.service', 'ufw.service', 'apparmor.service', 'unattended-upgrades.service', 'getty@tty1.service'])

export const isLifeline = (unit: string) => LIFELINE.has(unit)
export const isCriticalUnit = (unit: string) => LIFELINE.has(unit) || CRITICAL_EXTRA.has(unit) || unit.startsWith('systemd-') || unit.startsWith('user@')

/** Pacotes cuja atualização reinicia o Docker (e com ele todos os apps e o próprio painel). */
export const DOCKER_PACKAGES = /^(docker-ce|docker-ce-cli|docker\.io|containerd\.io|containerd|runc|docker-buildx-plugin|docker-compose-plugin)$/

// [u]: o pgrep -f veria o texto deste próprio script na linha de comando do sh e acusaria "ocupado" sempre.
export const STATUS_SCRIPT = String.raw`
. /etc/os-release 2>/dev/null
echo "OS|$PRETTY_NAME"
echo "KERNEL|$(uname -r)"
echo "HOST|$(hostname)"
echo "UPTIME|$(cut -d' ' -f1 /proc/uptime)"
[ -f /var/run/reboot-required ] && echo "REBOOT|1"
[ -f /var/run/reboot-required.pkgs ] && sed 's/^/REBOOTPKG|/' /var/run/reboot-required.pkgs
[ -f /var/lib/apt/periodic/update-success-stamp ] && echo "LISTS|$(stat -c %Y /var/lib/apt/periodic/update-success-stamp)"
echo "LISTS2|$(find /var/lib/apt/lists -maxdepth 1 -name '*Release' -printf '%T@\n' 2>/dev/null | sort -n | tail -1)"
UU=0
eval "$(apt-config shell UU APT::Periodic::Unattended-Upgrade 2>/dev/null)"
command -v unattended-upgrade >/dev/null || UU=0
echo "UNATTENDED|$UU"
if pgrep -x 'apt|apt-get|dpkg|aptitude' >/dev/null || pgrep -f '/usr/bin/[u]nattended-upgrade( |$)' >/dev/null; then echo "BUSY|1"; fi
apt list --upgradable 2>/dev/null | grep 'upgradable from' | sed 's/^/PKG|/'
`

const APT_UPDATE_SCRIPT = String.raw`
export DEBIAN_FRONTEND=noninteractive
apt-get -q -o DPkg::Lock::Timeout=120 update 2>&1 | tail -20
`

/**
 * O apt roda numa unidade do systemd, fora do Docker: se o pacote do Docker for atualizado
 * (o que reinicia o Docker e mata qualquer container), a instalação continua até o fim.
 * Só instala e acrescenta pacotes (upgrade --with-new-pkgs), nunca remove; mantém as configs locais.
 * O fim fica marcado no journal da unidade ("CAPATAZ-FIM <código>").
 */
const UPGRADE_JOB = String.raw`
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l APT_LISTCHANGES_FRONTEND=none
O="-o DPkg::Lock::Timeout=600 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold"
apt-get -q $O update
apt-get -q -y $O --with-new-pkgs upgrade
rc=$?
echo "CAPATAZ-FIM $rc"
exit $rc
`

const UPGRADE_START = String.raw`
systemd-run --quiet --no-block --unit="$1" --description="Capataz: atualização do sistema" \
  --expand-environment=no --property=TimeoutStartSec=infinity /bin/sh -c "$2"
`

const JOB_STATE_SCRIPT = String.raw`
echo "ACTIVE|$(systemctl is-active "$1" 2>/dev/null)"
journalctl -u "$1" --no-pager -o cat 2>/dev/null | grep '^CAPATAZ-FIM' | tail -1 | sed 's/^/END|/'
`

const JOB_LOG_SCRIPT = String.raw`journalctl -u "$1" -n "$2" --no-pager -o short-iso 2>&1`

const REBOOT_SCRIPT = String.raw`
systemd-run --quiet --on-active=15 --unit="$1" --description="Capataz: reinício do servidor" systemctl reboot
`

const CLEANUP_SIZE_SCRIPT = String.raw`
echo "JOURNAL|$(journalctl --disk-usage 2>/dev/null | grep -oE '[0-9.]+[KMGT]' | head -1)"
echo "APT|$(du -sk /var/cache/apt/archives 2>/dev/null | cut -f1)"
`

const CLEANUP_SCRIPT = String.raw`
case "$1" in
  journal) journalctl --vacuum-size=500M 2>&1 | tail -3 ;;
  apt) b=$(du -sk /var/cache/apt/archives | cut -f1); apt-get clean 2>&1; a=$(du -sk /var/cache/apt/archives | cut -f1); echo "FREED|$(( (b - a) * 1024 ))" ;;
esac
`

const SERVICES_SCRIPT = String.raw`
systemctl list-units --type=service --all --no-legend --no-pager --plain 2>/dev/null | sed 's/^/U|/'
systemctl list-unit-files --type=service --no-legend --no-pager 2>/dev/null | sed 's/^/F|/'
`

const SERVICE_LOGS_SCRIPT = String.raw`journalctl -u "$1" -n "$2" --no-pager -o short-iso 2>&1`

/**
 * $3 = "adiado": reiniciar o Docker mata o próprio auxiliar (e o painel). Nesse caso o systemd
 * faz a ação 3 s depois, numa unidade própria, e a resposta volta antes.
 */
const SERVICE_ACTION_SCRIPT = String.raw`
if [ "$3" = adiado ]; then
  systemd-run --quiet --on-active=3 --unit="capataz-acao-$(date +%s)" systemctl "$2" "$1" 2>&1
else
  systemctl "$2" "$1" 2>&1
fi
rc=$?
echo "ACTIVE|$(systemctl is-active "$1" 2>/dev/null)"
echo "ENABLED|$(systemctl is-enabled "$1" 2>/dev/null)"
exit $rc
`

/** "alsa-ucm-conf/resolute-updates 1.2.15.3-1ubuntu1.7 all [upgradable from: 1.2.15.3-1ubuntu1.5]" */
export function parsePackage(line: string): OsPackage | null {
  const m = /^([^/\s]+)\/(\S+)\s+(\S+)\s+\S+\s+\[upgradable from: ([^\]]+)\]/.exec(line.trim())
  if (!m) return null
  const repo = m[2]!
  return { name: m[1]!, repo, version: m[3]!, from: m[4]!.trim(), security: repo.split(',').some((r) => r.endsWith('-security')) }
}

export function parseStatus(output: string, now: number): Omit<OsStatus, 'job'> {
  const s: Omit<OsStatus, 'job'> = {
    checkedAt: now,
    hostname: '',
    os: '',
    kernel: '',
    uptimeSec: 0,
    rebootRequired: false,
    rebootPackages: [],
    listsUpdatedAt: null,
    packages: [],
    securityCount: 0,
    unattended: false,
    busy: false,
  }
  let lists2: number | null = null
  for (const raw of output.split('\n')) {
    const bar = raw.indexOf('|')
    if (bar < 0) continue
    const key = raw.slice(0, bar)
    const v = raw.slice(bar + 1).trim()
    if (key === 'OS') s.os = v
    else if (key === 'KERNEL') s.kernel = v
    else if (key === 'HOST') s.hostname = v
    else if (key === 'UPTIME') s.uptimeSec = Math.floor(Number(v) || 0)
    else if (key === 'REBOOT') s.rebootRequired = true
    else if (key === 'REBOOTPKG' && v) s.rebootPackages.push(v)
    else if (key === 'LISTS' && Number(v) > 0) s.listsUpdatedAt = Number(v) * 1000
    else if (key === 'LISTS2' && Number(v) > 0) lists2 = Math.floor(Number(v) * 1000)
    else if (key === 'UNATTENDED') s.unattended = v === '1'
    else if (key === 'BUSY') s.busy = true
    else if (key === 'PKG') {
      const p = parsePackage(v)
      if (p) s.packages.push(p)
    }
  }
  if (lists2 && (!s.listsUpdatedAt || lists2 > s.listsUpdatedAt)) s.listsUpdatedAt = lists2
  s.rebootPackages = [...new Set(s.rebootPackages)]
  s.securityCount = s.packages.filter((p) => p.security).length
  return s
}

/** Junta list-units (carregadas) com list-unit-files (instaladas). Modelos (foo@.service) ficam de fora. */
export function parseServices(output: string): SystemService[] {
  const units = new Map<string, SystemService>()
  const files = new Map<string, string>()
  for (const raw of output.split('\n')) {
    const line = raw.replace(/^([UF])\|[●*\s]*/, '$1|')
    if (line.startsWith('U|')) {
      const [unit, load, active, sub, ...desc] = line.slice(2).trim().split(/\s+/)
      if (!unit?.endsWith('.service') || !sub) continue
      units.set(unit, { unit, load: load!, active: active!, sub, description: desc.join(' '), enabled: null, critical: isCriticalUnit(unit), lifeline: isLifeline(unit) })
    } else if (line.startsWith('F|')) {
      const [unit, state] = line.slice(2).trim().split(/\s+/)
      if (unit?.endsWith('.service') && state) files.set(unit, state)
    }
  }
  for (const [unit, state] of files) {
    if (unit.endsWith('@.service')) continue
    const u = units.get(unit)
    if (u) u.enabled = state
    else units.set(unit, { unit, load: 'not-loaded', active: 'inactive', sub: 'dead', description: '', enabled: state, critical: isCriticalUnit(unit), lifeline: isLifeline(unit) })
  }
  for (const u of units.values()) if (u.enabled === null && files.has(u.unit.replace(/@[^.]*\.service$/, '@.service'))) u.enabled = files.get(u.unit.replace(/@[^.]*\.service$/, '@.service'))!
  return [...units.values()].sort((a, b) => a.unit.localeCompare(b.unit))
}

type Saved = { unit: string; kind: 'upgrade'; startedAt: number; startedBy: string; state: OsJob['state']; exitCode: number | null; finishedAt: number | null }

export class OsService {
  /** Cache curto: o status roda um auxiliar privilegiado; a tela pede de minuto em minuto. */
  private readonly maxAgeMs = 10 * 60_000

  constructor(
    private readonly host: HostAdapter,
    private readonly db: Db,
    private readonly image = TASK_IMAGE,
  ) {}

  private timers: NodeJS.Timeout[] = []

  /** Relê o sistema de 6 em 6 h (alertas) e acompanha a atualização em andamento a cada minuto. */
  start(everyMs = 6 * 3_600_000) {
    const refresh = () => void this.status(true).catch((err) => console.warn('sistema operacional:', err.message))
    this.timers.push(setTimeout(refresh, 90_000), setInterval(refresh, everyMs))
    this.timers.push(
      setInterval(() => {
        if (this.cached()?.job?.state === 'running') void this.job().catch(() => {})
      }, 60_000),
    )
    for (const t of this.timers) t.unref()
  }

  stop() {
    for (const t of this.timers) clearTimeout(t)
    this.timers = []
  }

  private async run(label: string, script: string, args: string[] = [], timeoutMs = 60_000) {
    return this.host.runTask({ image: this.image, cmd: ['/bin/sh', '-c', script, label, ...args], hostNs: true, timeoutMs })
  }

  private setting<T>(key: string): T | null {
    const row = this.db.prepare('select value_json from settings where key = ?').get(key) as { value_json: string } | undefined
    return row ? (JSON.parse(row.value_json) as T) : null
  }
  private save(key: string, value: unknown) {
    this.db
      .prepare('insert into settings (key, value_json) values (?, ?) on conflict(key) do update set value_json = excluded.value_json')
      .run(key, JSON.stringify(value))
  }

  /** Último status guardado (para alertas e para a tela, sem rodar nada). */
  cached(): OsStatus | null {
    const v = this.setting<unknown>('os_status')
    const r = v ? OsStatus.safeParse(v) : null
    return r?.success ? r.data : null
  }

  async status(refresh = false, now = Date.now()): Promise<OsStatus> {
    const c = this.cached()
    if (!refresh && c && now - c.checkedAt < this.maxAgeMs && c.job?.state !== 'running') return c
    const r = await this.run('os-status', STATUS_SCRIPT)
    if (r.code !== 0 && !r.output.includes('KERNEL|')) throw new ApiFailure('internal', `não consegui ler o sistema do servidor: ${r.output.slice(-300)}`)
    const s: OsStatus = { ...parseStatus(r.output, now), job: await this.job(now) }
    this.save('os_status', s)
    return s
  }

  /** apt update: só baixa a lista de pacotes (não instala nada). */
  async checkUpdates(): Promise<OsStatus> {
    await this.assertIdle()
    const r = await this.run('os-apt-update', APT_UPDATE_SCRIPT, [], 5 * 60_000)
    if (r.code !== 0) throw new ApiFailure('conflict', `apt update falhou: ${r.output.slice(-400)}`)
    return this.status(true)
  }

  /** Uma atualização por vez; reiniciar no meio dela quebraria o dpkg. */
  async assertIdle() {
    const job = await this.job()
    if (job?.state === 'running') throw new ApiFailure('conflict', 'já há uma atualização do sistema em andamento')
  }

  async upgrade(by: string, now = Date.now()): Promise<OsJob> {
    await this.assertIdle()
    const s = await this.status(true, now)
    if (s.busy) throw new ApiFailure('conflict', 'o apt já está rodando no servidor (atualização automática?); tente de novo em alguns minutos')
    const unit = `capataz-upgrade-${Math.floor(now / 1000)}.service`
    const r = await this.run('os-upgrade', UPGRADE_START, [unit, UPGRADE_JOB])
    if (r.code !== 0) throw new ApiFailure('internal', `não consegui iniciar a atualização: ${r.output.slice(-300)}`)
    const job: Saved = { unit, kind: 'upgrade', startedAt: now, startedBy: by, state: 'running', exitCode: null, finishedAt: null }
    this.save('os_job', job)
    this.save('os_status', { ...s, job })
    return job
  }

  /** Situação da última atualização. Enquanto roda, pergunta ao systemd; depois, fica guardada. */
  async job(now = Date.now()): Promise<OsJob | null> {
    const saved = this.setting<Saved>('os_job')
    if (!saved) return null
    if (saved.state !== 'running') return OsJob.parse(saved)
    const r = await this.run('os-job', JOB_STATE_SCRIPT, [saved.unit])
    const active = /ACTIVE\|(\S*)/.exec(r.output)?.[1] ?? ''
    if (active === 'active' || active === 'activating' || active === 'reloading') return OsJob.parse(saved)
    const end = /END\|CAPATAZ-FIM (\d+)/.exec(r.output)
    const done: Saved = end
      ? { ...saved, state: end[1] === '0' ? 'ok' : 'failed', exitCode: Number(end[1]), finishedAt: now }
      : { ...saved, state: 'interrupted', exitCode: null, finishedAt: now }
    this.save('os_job', done)
    const c = this.cached()
    if (c) this.save('os_status', { ...c, job: done })
    return OsJob.parse(done)
  }

  async jobLog(lines = 300): Promise<{ job: OsJob | null; lines: string[] }> {
    const job = await this.job()
    if (!job) return { job: null, lines: [] }
    const r = await this.run('os-job-log', JOB_LOG_SCRIPT, [job.unit, String(lines)])
    return { job, lines: r.output.split('\n').filter((l) => l && !l.startsWith('-- ')) }
  }

  async reboot(now = Date.now()): Promise<{ ok: true; at: number }> {
    await this.assertIdle()
    const unit = `capataz-reboot-${Math.floor(now / 1000)}`
    const r = await this.run('os-reboot', REBOOT_SCRIPT, [unit])
    if (r.code !== 0) throw new ApiFailure('internal', `não consegui agendar o reinício: ${r.output.slice(-300)}`)
    return { ok: true, at: now + 15_000 }
  }

  /** Tamanho do que dá para limpar sem perder nada importante (para a confirmação). */
  async cleanupSizes(): Promise<{ journal: string; aptBytes: number }> {
    const r = await this.run('os-cleanup-size', CLEANUP_SIZE_SCRIPT)
    return { journal: /JOURNAL\|(\S*)/.exec(r.output)?.[1] || '?', aptBytes: Number(/APT\|(\d+)/.exec(r.output)?.[1] ?? 0) * 1024 }
  }

  /** journal: mantém os 500 MB mais recentes; apt: apaga os pacotes já baixados (reinstalar baixa de novo). */
  async cleanup(kind: 'journal' | 'apt'): Promise<{ kind: string; freedBytes: number }> {
    const r = await this.run('os-cleanup', CLEANUP_SCRIPT, [kind], 5 * 60_000)
    if (r.code !== 0) throw new ApiFailure('conflict', `a limpeza falhou: ${r.output.slice(-300)}`)
    const freed = /FREED\|(\d+)/.exec(r.output)?.[1]
    const vac = /freed ([\d.]+[KMGT]?)/i.exec(r.output)?.[1]
    return { kind, freedBytes: freed ? Number(freed) : vac ? parseSize(vac) : 0 }
  }

  async services(): Promise<SystemService[]> {
    const r = await this.run('svc-list', SERVICES_SCRIPT)
    if (r.code !== 0 && !r.output.includes('U|')) throw new ApiFailure('internal', `não consegui listar os serviços: ${r.output.slice(-300)}`)
    return parseServices(r.output)
  }

  async serviceLogs(unit: string, lines = 200) {
    const r = await this.run('svc-logs', SERVICE_LOGS_SCRIPT, [unit, String(lines)])
    return { unit, lines: r.output.split('\n').filter((l) => l && !l.startsWith('-- ')) }
  }

  async serviceAction(unit: string, action: 'start' | 'stop' | 'restart' | 'enable' | 'disable') {
    if ((action === 'stop' || action === 'disable') && isLifeline(unit)) {
      throw new ApiFailure('forbidden', `${unit} mantém o acesso ao servidor ou o painel no ar: parar ou desligar por aqui não é permitido (use o SSH)`)
    }
    if (/^capataz-(upgrade|reboot)-/.test(unit)) throw new ApiFailure('forbidden', 'unidades do próprio Capataz não se mexem por aqui')
    const deferred = DOCKER_UNITS.has(unit) && action !== 'enable' && action !== 'disable'
    const r = await this.run('svc-action', SERVICE_ACTION_SCRIPT, [unit, action, deferred ? 'adiado' : 'agora'], 3 * 60_000)
    const active = /ACTIVE\|(\S*)/.exec(r.output)?.[1] ?? 'unknown'
    const enabled = /ENABLED\|(\S*)/.exec(r.output)?.[1] || null
    if (r.code !== 0) {
      const msg = r.output.split('\n').filter((l) => l && !/^(ACTIVE|ENABLED)\|/.test(l)).join(' ').slice(0, 400)
      throw new ApiFailure('conflict', `systemctl ${action} ${unit} falhou: ${msg || `código ${r.code}`}`)
    }
    return { unit, active: deferred ? 'reiniciando' : active, enabled }
  }
}
