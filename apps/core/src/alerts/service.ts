import type { Alert, AlertRule, AlertsInfo, HostMetrics, ImageUpdates, OsStatus } from '@capataz/shared'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Db } from '../db.js'
import type { HostAdapter } from '../docker/host.js'
import { redact } from '../redact.js'
import type { StacksRemote } from '../stacks/remote.js'
import type { StackService } from '../stacks/service.js'
import { ImageUpdates as ImageUpdatesSchema } from '@capataz/shared'
import { listTags, newerTag, parseImageRef, parseVersion } from '../updates/registry.js'

export interface Notifier {
  send(text: string): Promise<boolean>
}

/** Telegram só de saída: manda para os chats autorizados e ignora tudo que chega. */
export class TelegramNotifier implements Notifier {
  constructor(
    private readonly token: string,
    private readonly chatIds: string[],
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(text: string) {
    let ok = true
    for (const chat of this.chatIds) {
      try {
        const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: chat, text: redact(text), disable_web_page_preview: true }),
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) ok = false
      } catch {
        ok = false
      }
    }
    return ok
  }
}

type Condition = { key: string; rule: AlertRule; target: string | null; severity: Alert['severity']; message: string; link: string | null }

type Row = {
  key: string
  host_id: string
  rule: AlertRule
  target: string | null
  severity: Alert['severity']
  message: string
  status: Alert['status']
  first_seen: number
  last_seen: number
  last_notified: number | null
  resolved_at: number | null
}

const toAlert = (r: Row): Alert => ({
  key: r.key,
  hostId: r.host_id,
  rule: r.rule,
  target: r.target,
  severity: r.severity,
  message: r.message,
  status: r.status,
  firstSeen: r.first_seen,
  lastSeen: r.last_seen,
  resolvedAt: r.resolved_at,
})

const pct = (used: number, total: number) => (total > 0 ? Math.round((used / total) * 100) : 0)

export type AlertConfig = {
  diskPercent: number
  memoryPercent: number
  publicUrl: string | null
  /** Repetir um alerta que continua ativo, no máximo a cada (padrão 6 h). */
  repeatMs?: number
  /** Pasta onde os ganchos do Backrest gravam ok / error / warning (epoch em segundos). */
  backupStatusDir?: string | null
  /** Sem backup bem-sucedido há mais que isso, alerta (padrão 26 h: diário + folga). */
  backupMaxAgeHours?: number
  stacksRemote?: StacksRemote | null
  /** Para dizer de qual stack é cada imagem (e oferecer a atualização). */
  stacks?: StackService | null
  /** Último status do sistema operacional (sem rodar nada). */
  os?: { cached(): OsStatus | null } | null
  /** Consulta ao registry (testes trocam). */
  fetchImpl?: typeof fetch
}

type BackupStatus = { lastOk: number | null; lastError: number | null; lastWarning: number | null; maxAgeHours: number }

const hours = (ms: number) => Math.round(ms / 3_600_000)
const when = (ms: number) => new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })

/**
 * Avalia as regras periodicamente e mantém o estado de cada alerta (firing → resolved).
 * Notifica ao disparar, ao resolver e, se continuar ativo, no máximo a cada `repeatMs`.
 */
/** Lê o que os ganchos do Backrest gravaram. Conteúdo = epoch em segundos; se não der, vale a data do arquivo. */
export function readBackupStatus(dir: string | null | undefined, maxAgeHours?: number): BackupStatus | null {
  if (!dir) return null
  const read = (name: string) => {
    const f = join(dir, name)
    if (!existsSync(f)) return null
    const n = Number(readFileSync(f, 'utf8').trim())
    return Number.isFinite(n) && n > 1e9 ? n * 1000 : statSync(f).mtimeMs
  }
  return { lastOk: read('ok'), lastError: read('error'), lastWarning: read('warning'), maxAgeHours: maxAgeHours ?? 26 }
}

export class AlertService {
  private readonly lastState = new Map<string, string>()
  /** Containers que morreram e ainda não voltaram: o alerta fica aberto até rodarem de novo. */
  private readonly died = new Map<string, string>()
  private timer: NodeJS.Timeout | undefined
  private hostname: string | null = null

  constructor(
    private readonly db: Db,
    private readonly host: HostAdapter,
    private readonly metrics: { snapshot(): HostMetrics },
    readonly notifier: Notifier | null,
    private readonly cfg: AlertConfig,
  ) {}

  private updatesTimer: NodeJS.Timeout | undefined

  start(intervalMs = 30_000, updatesEveryMs = 6 * 3_600_000) {
    this.timer = setInterval(() => void this.evaluate().catch((err) => console.warn('alertas:', err.message)), intervalMs)
    this.timer.unref()
    const check = () => void this.checkImageUpdates().catch((err) => console.warn('atualizações de imagem:', err.message))
    setTimeout(check, 60_000).unref() // depois de subir, sem atrasar o início
    this.updatesTimer = setInterval(check, updatesEveryMs)
    this.updatesTimer.unref()
  }

  stop() {
    clearInterval(this.timer)
    clearInterval(this.updatesTimer)
  }

  private setting<T>(key: string): T | null {
    const row = this.db.prepare('select value_json from settings where key = ?').get(key) as { value_json: string } | undefined
    return row ? (JSON.parse(row.value_json) as T) : null
  }

  private saveSetting(key: string, value: unknown) {
    this.db
      .prepare('insert into settings (key, value_json) values (?, ?) on conflict(key) do update set value_json = excluded.value_json')
      .run(key, JSON.stringify(value))
  }

  /** Lê o que os ganchos do Backrest gravaram. Conteúdo = epoch em segundos; se não der, vale a data do arquivo. */
  backupStatus(): BackupStatus | null {
    return readBackupStatus(this.cfg.backupStatusDir, this.cfg.backupMaxAgeHours)
  }

  imageUpdates(): ImageUpdates {
    const v = this.setting<ImageUpdates>('image_updates')
    return v ? ImageUpdatesSchema.parse(v) : { checkedAt: null, updates: [], errors: [] }
  }

  /**
   * Por serviço em uso: (1) a mesma tag aponta para outra build no registry (digest; pega latest/stable)
   * e (2) há versão mais nova do mesmo jeito da tag fixa (10.10.7 → 10.11.2), pela lista de tags do registry.
   * Imagens construídas aqui (sem RepoDigests) e registries que não respondem ficam de fora (anotados em errors).
   */
  async checkImageUpdates(now = Date.now()): Promise<ImageUpdates> {
    const stacks = this.cfg.stacks ? await this.cfg.stacks.list().catch(() => []) : []
    const stackOf = new Map(stacks.map((s) => [s.project, s.name]))
    type Key = string
    const entries = new Map<Key, { image: string; containers: string[]; stack: string | null; service: string | null }>()
    const containers = await this.host.listContainers(true)
    const services = new Map<string, Map<string, string>>() // projeto → (container → serviço)
    for (const project of new Set(containers.map((c) => c.stack).filter((p): p is string => !!p))) {
      const imgs = await this.host.projectImages(project).catch(() => [])
      // projectImages devolve um item por container, na mesma ordem do docker ps; casamos pela imagem.
      services.set(project, new Map(imgs.map((i) => [i.ref, i.service])))
    }
    for (const c of containers) {
      if (c.image.includes('@sha256:') || c.image.startsWith('sha256:')) continue
      const service = c.stack ? (services.get(c.stack)?.get(c.image) ?? null) : null
      const stack = c.stack ? (stackOf.get(c.stack) ?? null) : null
      const key = `${stack ?? '-'}|${service ?? c.name}|${c.image}`
      const e = entries.get(key) ?? { image: c.image, containers: [], stack, service }
      e.containers.push(c.name)
      entries.set(key, e)
    }

    const tagsCache = new Map<string, Promise<string[]>>()
    const errors: string[] = []
    const updates: ImageUpdates['updates'] = []
    for (const e of entries.values()) {
      const d = await this.host.imageDigests(e.image).catch(() => ({ local: [] as string[], remote: null }))
      const digest = Boolean(d.remote && d.local.length && !d.local.includes(d.remote))
      let newTag: string | null = null
      let major = false
      let minorTag: string | null = null
      const ref = parseImageRef(e.image)
      if (ref && parseVersion(ref.tag)) {
        const key = `${ref.registry}/${ref.repo}`
        if (!tagsCache.has(key)) tagsCache.set(key, listTags(ref, this.cfg.fetchImpl))
        try {
          const n = newerTag(ref.tag, await tagsCache.get(key)!)
          if (n) {
            newTag = n.tag
            major = n.major
            minorTag = n.minorTag
          }
        } catch (err) {
          errors.push(`${e.image}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      if (digest || newTag) updates.push({ ...e, digest, newTag, major, minorTag })
    }
    const result: ImageUpdates = { checkedAt: now, updates, errors: [...new Set(errors)].slice(0, 20) }
    this.saveSetting('image_updates', result)
    return result
  }

  /** Depois de uma atualização: confere de novo em segundo plano (o alerta some sozinho). */
  recheckSoon() {
    void this.checkImageUpdates()
      .then(() => this.evaluate())
      .catch((err) => console.warn('reverificação de imagens:', err.message))
  }

  private link(path: string) {
    return this.cfg.publicUrl ? `${this.cfg.publicUrl}${path}` : null
  }

  async conditions(now = Date.now()): Promise<Condition[]> {
    const conds: Condition[] = []
    const add = (rule: AlertRule, target: string | null, severity: Alert['severity'], message: string, link: string | null) =>
      conds.push({ key: `${this.host.id}:${rule}:${target ?? '-'}`, rule, target, severity, message, link })

    for (const c of await this.host.listContainers(true)) {
      const prev = this.lastState.get(c.name)
      this.lastState.set(c.name, c.state)
      const link = this.link(`/containers/${encodeURIComponent(c.name)}`)
      if (c.health === 'unhealthy') add('container_unhealthy', c.name, 'critical', `${c.name} está unhealthy`, link)
      if (c.status.startsWith('Restarting')) add('container_restarting', c.name, 'critical', `${c.name} está reiniciando em loop`, link)
      const crashed = c.state === 'exited' && !/^Exited \(0\)/.test(c.status)
      if (prev === 'running' && crashed) this.died.set(c.name, c.status)
      if (c.state === 'running') this.died.delete(c.name)
      const died = this.died.get(c.name)
      if (died) add('container_died', c.name, 'critical', `${c.name} parou sozinho (${died})`, link)
    }

    const samples = this.metrics.snapshot().samples
    const last = samples.at(-1)
    for (const d of last?.disks ?? []) {
      const p = pct(d.usedBytes, d.totalBytes)
      if (p >= this.cfg.diskPercent) {
        add('disk_full', d.label, p >= 95 ? 'critical' : 'warning', `disco ${d.label} com ${p}% usado`, this.link('/'))
      }
    }
    // RAM alta só conta se ficou alta nas últimas 5 amostras (~50 s): pico momentâneo não é alerta.
    const recent = samples.slice(-5)
    if (recent.length === 5 && recent.every((s) => pct(s.memUsedBytes, s.memTotalBytes) >= this.cfg.memoryPercent)) {
      add('memory_high', null, 'warning', `RAM acima de ${this.cfg.memoryPercent}% há quase um minuto`, this.link('/'))
    }

    // Servidores pareados fora do ar há mais de 2 min (o poll do painel roda a cada 30 s).
    const offline = this.db
      .prepare("select id, name, last_seen, last_error from hosts where status = 'offline' and coalesce(last_seen, 0) < ?")
      .all(now - 120_000) as { id: string; name: string; last_seen: number | null; last_error: string | null }[]
    for (const h of offline) {
      const since = h.last_seen ? ` desde ${when(h.last_seen)}` : ''
      add('host_offline', h.id, 'critical', `servidor ${h.name} fora do ar${since}${h.last_error ? ` (${h.last_error.slice(0, 120)})` : ''}`, this.link('/hosts'))
    }

    // Backup (Backrest): falhou, terminou com avisos ou está atrasado.
    const b = this.backupStatus()
    if (b) {
      const ok = b.lastOk ?? 0
      if (b.lastError && b.lastError > ok) {
        add('backup_failed', 'backrest', 'critical', `o último backup falhou (${when(b.lastError)}); veja o Backrest`, null)
      } else if (b.lastWarning && b.lastWarning > ok) {
        add('backup_failed', 'backrest', 'warning', `o último backup terminou com avisos (arquivo ilegível?) em ${when(b.lastWarning)}`, null)
      }
      if (b.lastOk && now - b.lastOk > b.maxAgeHours * 3_600_000) {
        add('backup_late', 'backrest', 'warning', `nenhum backup bem-sucedido há ${hours(now - b.lastOk)} h`, null)
      }
    }

    for (const u of this.imageUpdates().updates) {
      const who = u.service && u.stack ? `${u.stack}/${u.service}` : u.containers.join(', ')
      const what = u.newTag
        ? `versão ${u.newTag} disponível (hoje ${u.image.split(':').at(-1)})${u.major ? ', versão maior: leia as notas antes' : ''}`
        : 'build nova da mesma tag no registry'
      add('image_update', u.image, 'info', `${who}: ${what}`, this.link('/updates'))
    }

    const os = this.cfg.os?.cached()
    if (os) {
      const link = this.link('/servidor?tab=sistema')
      // Com o unattended-upgrades ligado, as de segurança entram sozinhas de madrugada: fica só no relatório.
      if (os.securityCount > 0) {
        add('os_security_updates', 'apt', os.unattended ? 'info' : 'warning', `${os.securityCount} atualização(ões) de segurança do sistema pendente(s)`, link)
      }
      if (os.rebootRequired) {
        add('os_reboot_required', null, 'info', `o servidor pede reinício${os.rebootPackages.length ? ` (${os.rebootPackages.slice(0, 3).join(', ')})` : ''}`, link)
      }
      if (os.job && (os.job.state === 'failed' || os.job.state === 'interrupted')) {
        const why = os.job.state === 'failed' ? `terminou com erro (código ${os.job.exitCode})` : 'foi interrompida'
        add('os_upgrade_failed', os.job.unit, 'warning', `a atualização do sistema de ${when(os.job.startedAt)} ${why}; veja a saída no painel`, link)
      }
    }

    const push = this.cfg.stacksRemote?.state()
    if (push?.ok === false) {
      add('stacks_push_failed', 'stacks', 'warning', `a cópia do repo de stacks no remoto falhou: ${(push.error ?? '').slice(0, 200)}`, this.link('/system'))
    }

    // Deploy que falhou nas últimas 24 h e não foi seguido de um deploy bem-sucedido do mesmo app.
    const failed = this.db
      .prepare(
        `select d.app, d.error from deployments d
         where d.status = 'failed' and d.finished_at > ?
           and not exists (select 1 from deployments n where n.app = d.app and n.started_at > d.started_at and n.status = 'healthy')
         group by d.app`,
      )
      .all(now - 86_400_000) as { app: string; error: string | null }[]
    for (const f of failed) {
      add('deploy_failed', f.app, 'warning', `deploy de ${f.app} falhou: ${(f.error ?? '').slice(0, 200)}`, this.link(`/apps/${f.app}`))
    }
    return conds
  }

  async evaluate(now = Date.now()) {
    this.hostname ??= await this.host.info().then((i) => i.hostname, () => this.host.id)
    const conds = await this.conditions(now)
    const repeat = this.cfg.repeatMs ?? 6 * 3_600_000
    const get = this.db.prepare('select * from alerts where key = ?')

    for (const c of conds) {
      const row = get.get(c.key) as Row | undefined
      if (!row || row.status === 'resolved') {
        this.db
          .prepare(
            `insert into alerts (key, host_id, rule, target, severity, message, status, first_seen, last_seen, last_notified, resolved_at)
             values (?, ?, ?, ?, ?, ?, 'firing', ?, ?, null, null)
             on conflict(key) do update set severity = excluded.severity, message = excluded.message, status = 'firing',
               first_seen = excluded.first_seen, last_seen = excluded.last_seen, last_notified = null, resolved_at = null`,
          )
          .run(c.key, this.host.id, c.rule, c.target, c.severity, c.message, now, now)
        // info (ex.: imagem nova) não interrompe ninguém: entra só no relatório semanal.
        if (c.severity !== 'info') {
          await this.notify(c.key, `${c.severity === 'critical' ? '🔴' : '🟠'} [${this.hostname}] ${c.message}${c.link ? `\n${c.link}` : ''}`, now)
        }
      } else {
        this.db.prepare('update alerts set last_seen = ?, message = ?, severity = ? where key = ?').run(now, c.message, c.severity, c.key)
        if (c.severity !== 'info' && row.last_notified !== null && now - row.last_notified >= repeat) {
          await this.notify(c.key, `⏳ [${this.hostname}] ainda: ${c.message}${c.link ? `\n${c.link}` : ''}`, now)
        }
      }
    }

    const active = new Set(conds.map((c) => c.key))
    for (const row of this.db.prepare("select * from alerts where status = 'firing'").all() as Row[]) {
      if (active.has(row.key)) continue
      this.db.prepare("update alerts set status = 'resolved', resolved_at = ? where key = ?").run(now, row.key)
      if (row.severity !== 'info') await this.notify(row.key, `✅ [${this.hostname}] resolvido: ${row.message}`, now)
    }

    await this.weeklyReport(now)
  }

  private async notify(key: string, text: string, now: number) {
    if (!this.notifier) return
    if (await this.notifier.send(text)) this.db.prepare('update alerts set last_notified = ? where key = ?').run(now, key)
  }

  info(): AlertsInfo {
    const rows = this.db
      .prepare("select * from alerts order by case status when 'firing' then 0 else 1 end, last_seen desc limit 200")
      .all() as Row[]
    return {
      alerts: rows.map(toAlert),
      telegram: this.notifier !== null,
      thresholds: { diskPercent: this.cfg.diskPercent, memoryPercent: this.cfg.memoryPercent },
      backup: this.backupStatus(),
      imageUpdates: this.imageUpdates(),
      stacksRemote: null,
    }
  }

  remote() {
    return this.cfg.stacksRemote ?? null
  }

  /** Igual a info(), com a chave pública do remoto de stacks (lê arquivo). */
  async fullInfo(): Promise<AlertsInfo> {
    const r = this.cfg.stacksRemote
    if (!r) return this.info()
    const s = r.state()
    return {
      ...this.info(),
      stacksRemote: { url: r.url, publicKey: await r.existingPublicKey(), lastPushAt: s.at, lastSha: s.sha, ok: s.ok, error: s.error },
    }
  }

  async test() {
    if (!this.notifier) return { sent: false }
    return { sent: await this.notifier.send(`✓ Teste do Capataz: as notificações estão chegando.`) }
  }

  /** Domingo, a partir das 10 h (hora do servidor), uma vez por semana. */
  async weeklyReport(now = Date.now(), force = false) {
    if (!this.notifier) return false
    const d = new Date(now)
    // Só no domingo, a partir das 10 h. Servidor desligado no domingo = semana sem relatório (sem "recuperar" na quarta).
    const sunday10 = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 10).getTime()
    const row = this.db.prepare("select value_json from settings where key = 'weekly_report_last'").get() as
      | { value_json: string }
      | undefined
    const last = row ? Number(JSON.parse(row.value_json)) : 0
    if (!force && (d.getDay() !== 0 || now < sunday10 || last >= sunday10)) return false

    const containers = await this.host.listContainers(true)
    const week = now - 7 * 86_400_000
    const deploys = this.db
      .prepare("select status, count(*) as n from deployments where started_at > ? group by status")
      .all(week) as { status: string; n: number }[]
    const changes = (this.db
      .prepare("select count(*) as n from audit_events where ts > ? and decision = 'allow' and operation not like 'auth.%'")
      .get(week) as { n: number }).n
    const firing = (this.db.prepare("select count(*) as n from alerts where status = 'firing'").get() as { n: number }).n
    const disks = (this.metrics.snapshot().samples.at(-1)?.disks ?? []).map((x) => `${x.label} ${pct(x.usedBytes, x.totalBytes)}%`)
    const backup = this.backupStatus()
    const updates = this.imageUpdates().updates
    const ok = deploys.find((x) => x.status === 'healthy')?.n ?? 0
    const bad = deploys.find((x) => x.status === 'failed')?.n ?? 0
    const sent = await this.notifier.send(
      [
        `📋 Semana no ${this.hostname ?? this.host.id}`,
        `Containers: ${containers.filter((c) => c.state === 'running').length} rodando de ${containers.length}`,
        `Alertas ativos: ${firing}`,
        `Deploys: ${ok} ok, ${bad} com falha`,
        `Ações registradas na auditoria: ${changes}`,
        disks.length ? `Discos: ${disks.join(' · ')}` : '',
        backup
          ? `Backup: ${backup.lastOk ? `último ok há ${hours(now - backup.lastOk)} h` : 'nenhum registrado ainda'}${
              backup.lastError && backup.lastError > (backup.lastOk ?? 0) ? ' · o último FALHOU' : ''
            }`
          : '',
        updates.length ? `Imagens com versão nova: ${updates.map((u) => u.image).slice(0, 8).join(', ')}${updates.length > 8 ? '…' : ''}` : '',
        this.cfg.publicUrl ?? '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    if (sent) {
      this.db
        .prepare("insert into settings (key, value_json) values ('weekly_report_last', ?) on conflict(key) do update set value_json = excluded.value_json")
        .run(JSON.stringify(now))
    }
    return sent
  }
}
