// Linha do tempo de incidentes: "por que caiu às 3h?". Junta, num período, o que o servidor, o Docker
// e o próprio painel registraram. Cada fonte é independente: se uma falhar, as outras aparecem.
import { OPS, type OpName, type Timeline, type TimelineEvent } from '@capataz/shared'
import type { Db } from '../db.js'
import type { BackupStatus } from './diagnosis.js'
import { sections, type HostRunner } from './runner.js'

/** $1 = início (epoch em segundos). */
const SCRIPT = String.raw`
echo "TZ|$(date +%z)"
journalctl --list-boots --no-pager 2>/dev/null | tail -12 | sed 's/^/BOOT|/'
for i in -1 -2 -3 -4 -5 -6 -7 -8 -9 -10; do
  n=$(journalctl -b "$i" -n 80 --no-pager -o cat 2>/dev/null | grep -cE 'System is (powering down|rebooting)|Reached target .*(Power-Off|Reboot|Shutdown|Halt)|reboot: (Restarting|Power down)|Journal stopped')
  echo "CLEAN|$i|$n"
done
journalctl -k --since "@$1" --no-pager -o short-unix 2>/dev/null | grep -iE 'killed process|out of memory|I/O error|EXT4-fs error|BTRFS (error|critical)|XFS .*(error|corrupt)|nvme.*(timeout|error)|ata[0-9.]+: (failed|error|exception)|medium error|Buffer I/O|hardware error|mce:' | tail -200 | sed 's/^/K|/'
journalctl _PID=1 --since "@$1" --no-pager -o short-unix 2>/dev/null | grep -E 'Failed with result|Main process exited, code=(killed|dumped)' | tail -200 | sed 's/^/S|/'
for f in /var/log/apt/history.log; do
  [ -r "$f" ] && awk '/^Start-Date:/ {s = $2 " " $3} /^Commandline:/ {c = substr($0, 14, 140)} /^(Upgrade|Install|Remove):/ {n[$1] += gsub(/\), /, "") + 1} /^End-Date:/ {print "APT|" s "|" (n["Upgrade:"] + 0) "|" (n["Install:"] + 0) "|" (n["Remove:"] + 0) "|" c; delete n; c = ""}' "$f"
done
`

/** "+0000" / "-0300" → minutos a somar para chegar em UTC. */
const tzMinutes = (z: string) => {
  const m = /^([+-])(\d\d)(\d\d)$/.exec(z.trim())
  return m ? (m[1] === '+' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0
}
/** "2026-11-25 19:21:16" no fuso do servidor → ms. */
function localToMs(s: string, tz: number) {
  const m = /(\d{4})-(\d\d)-(\d\d)\s+(\d\d):(\d\d):(\d\d)/.exec(s)
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) + tz * 60_000 : NaN
}

/** "1795636583.123456 meu-homelab kernel: mensagem" → instante e mensagem. */
function shortUnix(line: string) {
  const m = /^(\d+(?:\.\d+)?)\s+\S+\s+([^:]+):\s?(.*)$/.exec(line)
  return m ? { ts: Math.round(Number(m[1]) * 1000), ident: m[2]!, msg: m[3]! } : null
}

/** Saída do script → eventos do servidor (ligou/desligou, kernel, serviços, apt). */
export function hostEvents(output: string, from: number, to: number): TimelineEvent[] {
  const s = sections(output)
  const tz = tzMinutes(s.get('TZ')?.[0] ?? '+0000')
  const events: TimelineEvent[] = []
  const inRange = (ts: number) => Number.isFinite(ts) && ts >= from && ts <= to
  const clean = new Map((s.get('CLEAN') ?? []).map((l) => [Number(l.split('|')[0]), Number(l.split('|')[1] ?? 0) > 0]))
  // " -1 9388… Wed 2026-11-25 17:32:57 UTC Wed 2026-11-25 19:35:03 UTC"
  const boots = (s.get('BOOT') ?? [])
    .map((l) => {
      const m = /^\s*(-?\d+)\s+\S+\s+\w+\s+(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\s+\S+\s+\w+\s+(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/.exec(l)
      return m ? { idx: Number(m[1]), first: localToMs(m[2]!, tz), last: localToMs(m[3]!, tz) } : null
    })
    .filter((b): b is { idx: number; first: number; last: number } => !!b)
    .sort((a, b) => a.idx - b.idx)
  for (let i = 0; i < boots.length; i++) {
    const b = boots[i]!
    const prev = boots[i - 1]
    if (inRange(b.first)) {
      const off = prev ? b.first - prev.last : null
      events.push({
        ts: b.first,
        kind: 'boot',
        severity: 'info',
        title: 'Servidor ligou',
        detail: off && off > 5 * 60_000 ? `ficou desligado por ${duration(off)}` : null,
        link: null,
      })
    }
    if (b.idx < 0 && inRange(b.last)) {
      const ok = clean.get(b.idx)
      events.push({
        ts: b.last,
        kind: 'shutdown',
        severity: ok === false ? 'crit' : 'info',
        title: ok === false ? 'Servidor parou de repente' : 'Servidor desligou ou reiniciou',
        detail: ok === false ? 'sem sinal de desligamento normal no log: queda de energia, travamento ou botão de força' : null,
        link: null,
      })
    }
  }
  for (const l of s.get('K') ?? []) {
    const e = shortUnix(l)
    if (!e || !inRange(e.ts)) continue
    const oom = /killed process|out of memory/i.test(e.msg)
    const who = /Killed process \d+ \(([^)]+)\)/i.exec(e.msg)?.[1]
    events.push({
      ts: e.ts,
      kind: oom ? 'oom' : 'kernel',
      severity: oom ? 'warn' : 'crit',
      title: oom ? `Falta de memória: o kernel matou ${who ?? 'um processo'}` : 'Erro de hardware ou disco no kernel',
      detail: e.msg.slice(0, 240),
      link: null,
    })
  }
  for (const l of s.get('S') ?? []) {
    const e = shortUnix(l)
    if (!e || !inRange(e.ts)) continue
    const unit = /^([^:\s]+\.(?:service|scope|mount|timer|socket)):/.exec(e.msg)?.[1] ?? 'serviço'
    if (/^docker-[0-9a-f]{12,}\.scope$/.test(unit)) continue // o Docker conta a história dos containers
    events.push({ ts: e.ts, kind: 'service', severity: 'warn', title: `${unit} falhou`, detail: e.msg.slice(0, 240), link: '/servidor?tab=sistema' })
  }
  for (const l of s.get('APT') ?? []) {
    const [start, up, inst, rem, cmd] = l.split('|')
    const ts = localToMs(start ?? '', tz)
    if (!inRange(ts)) continue
    const parts = [Number(up) && `${up} atualizado(s)`, Number(inst) && `${inst} instalado(s)`, Number(rem) && `${rem} removido(s)`].filter(Boolean)
    const auto = /unattended-upgrade/.test(cmd ?? '')
    events.push({
      ts,
      kind: 'update',
      severity: 'info',
      title: auto ? 'Atualização automática do sistema' : 'Pacotes do sistema alterados',
      detail: parts.length ? parts.join(', ') : (cmd ?? null),
      link: '/servidor?tab=sistema',
    })
  }
  return events
}

export function duration(ms: number) {
  const h = ms / 3_600_000
  if (h >= 48) return `${Math.round(h / 24)} dias`
  if (h >= 1) return `${Math.round(h)} h`
  return `${Math.max(1, Math.round(ms / 60_000))} min`
}

type Ev = { time: number; action: string; name: string; exitCode: string | null }

/** Eventos do Docker → só o que conta história: morreu com erro, OOM, reiniciou, ficou unhealthy. */
export function dockerEvents(list: Ev[]): TimelineEvent[] {
  const out: TimelineEvent[] = []
  for (const e of list) {
    if (/^capataz-(tarefa|shell-servidor)-/.test(e.name)) continue // auxiliares do próprio painel
    const link = `/containers/${encodeURIComponent(e.name)}`
    if (e.action === 'oom') out.push({ ts: e.time, kind: 'oom', severity: 'warn', title: `${e.name} estourou o limite de memória`, detail: null, link })
    else if (e.action === 'die' && e.exitCode && e.exitCode !== '0')
      out.push({ ts: e.time, kind: 'container', severity: 'warn', title: `${e.name} parou com erro`, detail: `código de saída ${e.exitCode}${e.exitCode === '137' ? ' (morto: falta de memória ou parada forçada)' : ''}`, link })
    else if (e.action === 'restart') out.push({ ts: e.time, kind: 'container', severity: 'info', title: `${e.name} reiniciou`, detail: null, link })
    else if (e.action === 'health_status: unhealthy') out.push({ ts: e.time, kind: 'container', severity: 'crit', title: `${e.name} ficou com falha (unhealthy)`, detail: null, link })
  }
  return out
}

const ACTION_OPS = new Set(Object.entries(OPS).filter(([n, m]) => m.risk !== 'read' && !n.startsWith('files.')).map(([n]) => n))

export class TimelineService {
  constructor(
    private readonly runner: HostRunner,
    private readonly db: Db,
    private readonly backup: () => BackupStatus | null,
  ) {}

  async list(hours: number, opts: { audit: boolean }, now = Date.now()): Promise<Timeline> {
    const from = now - hours * 3_600_000
    const sources: Timeline['sources'] = []
    const events: TimelineEvent[] = []
    const source = async (name: string, fn: () => Promise<TimelineEvent[]> | TimelineEvent[]) => {
      try {
        events.push(...(await fn()))
        sources.push({ name, ok: true, error: null })
      } catch (err) {
        sources.push({ name, ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    }
    await Promise.all([
      source('servidor', async () => hostEvents((await this.runner.run('timeline', SCRIPT, [String(Math.floor(from / 1000))], 60_000)).output, from, now)),
      source('docker', async () => dockerEvents(await this.runner.host.events(from, now))),
    ])
    await source('alertas', () =>
      (this.db.prepare('select rule, target, severity, message, first_seen, resolved_at from alerts where first_seen between ? and ? or resolved_at between ? and ?').all(from, now, from, now) as {
        rule: string
        severity: string
        message: string
        first_seen: number
        resolved_at: number | null
      }[]).flatMap((a) => [
        ...(a.first_seen >= from
          ? [{ ts: a.first_seen, kind: 'alert' as const, severity: a.severity === 'critical' ? ('crit' as const) : a.severity === 'warning' ? ('warn' as const) : ('info' as const), title: `Alerta: ${a.message}`, detail: null, link: '/atividade?tab=alertas' }]
          : []),
        ...(a.resolved_at && a.resolved_at >= from && a.resolved_at <= now
          ? [{ ts: a.resolved_at, kind: 'alert' as const, severity: 'info' as const, title: `Resolvido: ${a.message}`, detail: null, link: '/atividade?tab=alertas' }]
          : []),
      ]),
    )
    await source('backup', () => {
      const b = this.backup()
      if (!b) return []
      const list: TimelineEvent[] = []
      if (b.lastOk && b.lastOk >= from) list.push({ ts: b.lastOk, kind: 'backup', severity: 'info', title: 'Backup terminou bem', detail: null, link: null })
      if (b.lastError && b.lastError >= from) list.push({ ts: b.lastError, kind: 'backup', severity: 'crit', title: 'Backup falhou', detail: 'veja o Backrest', link: null })
      if (b.lastWarning && b.lastWarning >= from) list.push({ ts: b.lastWarning, kind: 'backup', severity: 'warn', title: 'Backup terminou com avisos', detail: null, link: null })
      return list
    })
    if (opts.audit) {
      await source('painel', () =>
        (this.db
          .prepare("select ts, username, operation, target, decision, error from audit_events where ts between ? and ? and decision in ('allow', 'error') order by ts desc limit 500")
          .all(from, now) as { ts: number; username: string | null; operation: string; target: string | null; decision: string; error: string | null }[])
          .filter((a) => ACTION_OPS.has(a.operation))
          .map((a) => ({
            ts: a.ts,
            kind: 'action' as const,
            severity: a.decision === 'error' ? ('warn' as const) : ('info' as const),
            title: `${OPS[a.operation as OpName]?.title ?? a.operation}${a.target ? `: ${a.target}` : ''}`,
            detail: `por ${a.username ?? '?'}${a.decision === 'error' ? ` — falhou: ${(a.error ?? '').slice(0, 160)}` : ''}`,
            link: null,
          })),
      )
    }
    events.sort((a, b) => b.ts - a.ts)
    return { from, to: now, events: events.slice(0, 1000), sources }
  }
}
