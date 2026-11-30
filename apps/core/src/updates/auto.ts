import { ALL_HOSTS, type AutoUpdateReport } from '@capataz/shared'
import type { AlertService } from '../alerts/service.js'
import type { Db } from '../db.js'
import { executeOp, type ExecDeps } from '../ops/execute.js'
import type { Actor } from '../ops/policy.js'

const ACTOR: Actor = { userId: 0, username: 'atualização automática', bindings: [{ hostId: ALL_HOSTS, role: 'admin' }], channel: 'system' }
const SETTING = 'auto_update_report'

export type AutoUpdateConfig = {
  /** Hora local (0–23) e fuso: roda a partir de hh:30, depois do backup das 03:00. */
  hour: number
  timeZone: string
}

/** Hora, minuto e dia (AAAA-MM-DD) no fuso escolhido, sem depender do fuso do container. */
export function localParts(now: number, timeZone: string) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const p = Object.fromEntries(f.formatToParts(new Date(now)).map((x) => [x.type, x.value]))
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) }
}

/**
 * Atualização automática de madrugada, por stack (opção no capataz.json):
 *  - "build": só build nova da mesma tag (latest/stable);
 *  - "minor": também versão nova que não muda o primeiro número.
 * Versão maior nunca é automática. Cada atualização passa pelo mesmo caminho do painel
 * (política, auditoria, cópia dos dados, espera da saúde e volta sozinha), como o ator "atualização automática".
 * Só roda com o backup em dia; o resultado vai para o Telegram e fica na tela de Atualizações.
 */
export class AutoUpdater {
  private timer: NodeJS.Timeout | undefined
  private busy = false

  constructor(
    private readonly db: Db,
    private readonly exec: ExecDeps,
    private readonly alerts: AlertService,
    private readonly cfg: AutoUpdateConfig,
  ) {}

  config() {
    return this.cfg
  }

  report(): AutoUpdateReport | null {
    const row = this.db.prepare('select value_json from settings where key = ?').get(SETTING) as { value_json: string } | undefined
    return row ? (JSON.parse(row.value_json) as AutoUpdateReport) : null
  }

  private save(r: AutoUpdateReport) {
    this.db
      .prepare('insert into settings (key, value_json) values (?, ?) on conflict(key) do update set value_json = excluded.value_json')
      .run(SETTING, JSON.stringify(r))
  }

  /** Chamado a cada 10 min: roda uma vez por dia, a partir de hh:30 no fuso configurado. */
  async tick(now = Date.now()) {
    const t = localParts(now, this.cfg.timeZone)
    if (t.hour < this.cfg.hour || (t.hour === this.cfg.hour && t.minute < 30)) return null
    if (this.report()?.day === t.day) return null
    return this.run(now)
  }

  async run(now = Date.now()): Promise<AutoUpdateReport | null> {
    if (this.busy) return null
    this.busy = true
    try {
      const day = localParts(now, this.cfg.timeZone).day
      const stacks = this.exec.stacks
      if (!stacks) return null
      const modes: { name: string; mode: 'build' | 'minor' }[] = []
      for (const s of await stacks.list()) {
        const mode = (await stacks.settings(s.name)).autoUpdate
        if (mode === 'build' || mode === 'minor') modes.push({ name: s.name, mode })
      }
      const base = { day, at: now, results: [] as AutoUpdateReport['results'] }
      if (!modes.length) {
        const r = { ...base, skipped: null }
        this.save(r)
        return r
      }

      // Backup em dia é condição: sem ele, a cópia antes de atualizar seria a única rede de proteção.
      const b = this.alerts.backupStatus()
      const backupProblem = !b
        ? null
        : !b.lastOk
          ? 'nenhum backup bem-sucedido registrado'
          : b.lastError && b.lastError > b.lastOk
            ? 'o último backup falhou'
            : now - b.lastOk > b.maxAgeHours * 3_600_000
              ? 'o backup está atrasado'
              : null
      if (backupProblem) {
        const r = { ...base, skipped: `nada foi atualizado: ${backupProblem}` }
        this.save(r)
        await this.alerts.notifier?.send(`🟠 Atualização automática pulada: ${backupProblem}.`)
        return r
      }

      const updates = (await this.alerts.checkImageUpdates(now)).updates
      for (const { name, mode } of modes) {
        const mine = updates.filter((u) => u.stack === name)
        const steps: { service: string | null; op: 'stack.update_images' | 'stack.set_image'; input: Record<string, unknown>; label: string }[] = []
        if (mine.some((u) => u.digest)) steps.push({ service: null, op: 'stack.update_images', input: { name }, label: 'build nova' })
        if (mode === 'minor') {
          for (const u of mine.filter((x) => x.minorTag && x.service)) {
            const at = u.image.lastIndexOf(':')
            const image = `${at > u.image.lastIndexOf('/') ? u.image.slice(0, at) : u.image}:${u.minorTag}`
            steps.push({ service: u.service, op: 'stack.set_image', input: { name, service: u.service, image }, label: `→ ${u.minorTag}` })
          }
        }
        for (const s of steps) {
          try {
            const out = await executeOp(this.exec, ACTOR, s.op, s.input)
            base.results.push({ stack: name, service: s.service, change: s.label, ok: out.status === 'done', message: out.status === 'done' ? null : 'pediu confirmação' })
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            // Compose já editado para essa versão, só falta aplicar: é decisão sua, não falha da madrugada.
            const pending = /já pede/.test(message)
            base.results.push({ stack: name, service: s.service, change: s.label, ok: pending ? null : false, message })
          }
        }
        const skippedMajor = mine.filter((u) => u.major && u.newTag !== u.minorTag)
        for (const u of skippedMajor) {
          base.results.push({ stack: name, service: u.service, change: `→ ${u.newTag}`, ok: null, message: 'versão maior: fica para você decidir' })
        }
      }
      const r = { ...base, skipped: null }
      this.save(r)
      if (r.results.length) {
        const lines = r.results.map(
          (x) => `${x.ok === true ? '✅' : x.ok === false ? '❌' : '⏸'} ${x.stack}${x.service ? `/${x.service}` : ''} ${x.change}${x.message ? `: ${x.message.slice(0, 160)}` : ''}`,
        )
        await this.alerts.notifier?.send(['🔄 Atualizações da madrugada', ...lines].join('\n'))
      }
      return r
    } finally {
      this.busy = false
    }
  }

  start(intervalMs = 10 * 60_000) {
    this.timer = setInterval(() => void this.tick().catch((err) => console.warn('atualização automática:', err.message)), intervalMs)
    this.timer.unref()
  }

  stop() {
    clearInterval(this.timer)
  }
}
