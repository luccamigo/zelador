import type { AppDetail, AppEnvVar, AppPreview, AppSpec, AppSummary, Deployment, DeploymentLog } from '@capataz/shared'
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { lstat, mkdir, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import type { Db } from '../db.js'
import type { HostAdapter } from '../docker/host.js'
import { ApiFailure } from '../errors.js'
import { redact } from '../redact.js'
import { analyzeCompose } from '../stacks/analyze.js'
import type { StackService } from '../stacks/service.js'
import { buildEnv, generateCompose, maskSpec, parseEnvFile } from './compose-gen.js'
import type { SourceManager } from './source.js'

const LOG_CHUNK = 256 * 1024

type StoredApp = { spec: AppSpec; createdAt: number; createdBy: string }
type Meta = {
  project: string
  projectDirectory: string | null
  importedFrom: string | null
  importedAt: number
  app?: StoredApp
}

type DeploymentRow = {
  id: string
  app: string
  status: Deployment['status']
  reason: Deployment['reason']
  source_ref: string | null
  image_tag: string | null
  requested_by: string
  started_at: number
  finished_at: number | null
  error: string | null
}

const toDeployment = (r: DeploymentRow): Deployment => ({
  id: r.id,
  app: r.app,
  status: r.status,
  reason: r.reason,
  sourceRef: r.source_ref,
  imageTag: r.image_tag,
  requestedBy: r.requested_by,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  error: r.error,
})

const sourceLabel = (s: AppSpec['source']) =>
  s.type === 'image' ? s.image : s.type === 'git' ? `${s.url}#${s.branch}` : s.type === 'upload' ? 'pasta enviada' : 'compose próprio'

const inside = (base: string, path: string) => {
  const rel = relative(base, path)
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith('/'))
}

export class AppService {
  private queue: Promise<void> = Promise.resolve()
  /** Deploys rodando agora (para testes e para não aceitar dois do mesmo app). */
  readonly running = new Set<string>()

  constructor(
    private readonly db: Db,
    private readonly stacks: StackService,
    private readonly host: HostAdapter,
    private readonly sources: SourceManager,
    private readonly cfg: {
      dataDir: string
      tailscaleIp: string | null
      healthTimeoutMs?: number
      healthPollMs?: number
    },
  ) {}

  // --- leitura ------------------------------------------------------------------------

  private async meta(name: string): Promise<Meta | null> {
    const raw = await readFile(join(this.stacks.dirOf(name), 'capataz.json'), 'utf8').catch(() => null)
    return raw ? (JSON.parse(raw) as Meta) : null
  }

  private async app(name: string): Promise<{ meta: Meta; app: StoredApp }> {
    const meta = await this.meta(name)
    if (!meta?.app) throw new ApiFailure('not_found', `app "${name}" não encontrado`)
    return { meta, app: meta.app }
  }

  private urls(spec: AppSpec) {
    return spec.ports
      .filter((p) => p.bind !== 'local' && p.protocol === 'tcp')
      .map((p) => `http://${p.bind === 'tailscale' && this.cfg.tailscaleIp ? this.cfg.tailscaleIp : '<ip-do-servidor>'}:${p.host}`)
  }

  private deployments(app: string, limit: number): Deployment[] {
    return (this.db
      .prepare('select * from deployments where app = ? order by started_at desc limit ?')
      .all(app, limit) as DeploymentRow[]).map(toDeployment)
  }

  async list(): Promise<AppSummary[]> {
    const containers = await this.host.listContainers(true)
    const out: AppSummary[] = []
    for (const s of await this.stacks.list()) {
      const meta = await this.meta(s.name)
      if (!meta?.app) continue
      const mine = containers.filter((c) => c.stack === s.project)
      out.push({
        name: s.name,
        sourceType: meta.app.spec.source.type,
        sourceLabel: sourceLabel(meta.app.spec.source),
        urls: this.urls(meta.app.spec),
        running: mine.filter((c) => c.state === 'running').length,
        total: mine.length,
        lastDeployment: this.deployments(s.name, 1)[0] ?? null,
      })
    }
    return out
  }

  async read(name: string): Promise<AppDetail> {
    const summary = (await this.list()).find((a) => a.name === name)
    const { app } = await this.app(name)
    if (!summary) throw new ApiFailure('not_found', `app "${name}" não encontrado`)
    const spec = maskSpec(app.spec)
    return {
      ...summary,
      spec: spec.source.type === 'compose' ? { ...spec, source: { type: 'compose', compose: spec.source.compose } } : spec,
      deployments: this.deployments(name, 20),
      deployKey: await this.sources.deployKey(name),
    }
  }

  // --- pré-visualização ------------------------------------------------------------------

  private placeholderImage(spec: AppSpec) {
    return spec.source.type === 'image' ? spec.source.image : `capataz-${spec.name}:proximo-build`
  }

  async preview(spec: AppSpec): Promise<AppPreview> {
    const compose = generateCompose(spec, this.placeholderImage(spec), this.cfg.tailscaleIp)
    const tmp = join(this.cfg.dataDir, 'tmp', randomBytes(6).toString('hex'))
    await mkdir(tmp, { recursive: true, mode: 0o700 })
    try {
      await writeFile(join(tmp, '.env'), buildEnv(spec.env, new Map()).content, { mode: 0o600 })
      const r = await this.stacks.validateIn(tmp, spec.name, tmp, compose)
      return {
        compose,
        valid: r.ok,
        errors: r.ok ? [] : [r.error],
        issues: analyzeCompose(r.ok ? r.doc : {}),
      }
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }

  // --- mudanças ----------------------------------------------------------------------

  private writeMeta(dir: string, meta: Meta) {
    return this.stacks.writeFileAtomic(join(dir, 'capataz.json'), JSON.stringify(meta, null, 2) + '\n')
  }

  async create(spec: AppSpec, author: string, userId: number | null): Promise<string> {
    const dir = this.stacks.dirOf(spec.name)
    if (existsSync(dir)) throw new ApiFailure('conflict', `já existe uma pasta "${spec.name}" na raiz de stacks`)
    if (spec.source.type === 'git') this.sources.validateUrl(spec.source.url)
    if (spec.source.type === 'upload') this.claimUpload(spec.source.uploadId, userId)

    await mkdir(dir, { recursive: true })
    const env = buildEnv(spec.env, new Map())
    await writeFile(join(dir, '.env'), env.content, { mode: 0o600 })
    const stored: AppSpec = { ...spec, env: env.stored }
    await this.writeMeta(dir, {
      project: spec.name,
      projectDirectory: null,
      importedFrom: null,
      importedAt: Date.now(),
      app: { spec: stored, createdAt: Date.now(), createdBy: author },
    })
    // O compose definitivo é escrito pelo deploy (depois do build); este marca o stack como existente.
    await this.stacks.writeFileAtomic(join(dir, 'compose.yaml'), generateCompose(stored, this.placeholderImage(spec), this.cfg.tailscaleIp))
    // Chegou aqui: sem perigo, ou um Admin aprovou a confirmação do app.create.
    await this.stacks.approveDangers(spec.name, author)
    return this.enqueue(spec.name, 'create', author)
  }

  async setAutoDeploy(name: string, enabled: boolean, author: string) {
    const { meta, app } = await this.app(name)
    if (app.spec.source.type !== 'git') throw new ApiFailure('invalid_input', 'deploy automático só vale para apps de repositório git')
    const dir = this.stacks.dirOf(name)
    await this.writeMeta(dir, { ...meta, app: { ...app, spec: { ...app.spec, source: { ...app.spec.source, autoDeploy: enabled } } } })
    await this.stacks.commit(author, `${enabled ? 'Liga' : 'Desliga'} o deploy automático de ${name}`, [join(dir, 'capataz.json')])
  }

  /**
   * Deploy automático: para cada app git com a opção ligada, compara o commit da branch no remoto
   * com o último deploy. Commit novo → entra na fila (motivo "push"). Um commit que já falhou não
   * é tentado de novo sozinho (evita loop); o próximo push tenta.
   */
  async checkAutoDeploy(): Promise<string[]> {
    const started: string[] = []
    for (const s of await this.stacks.list()) {
      const meta = await this.meta(s.name).catch(() => null)
      const src = meta?.app?.spec.source
      if (src?.type !== 'git' || !src.autoDeploy || this.running.has(s.name)) continue
      const head = await this.sources.remoteHead(s.name, src.url, src.branch).catch((err: Error) => {
        console.warn(`deploy automático de ${s.name}:`, err.message)
        return null
      })
      if (!head) continue
      const last = this.db
        .prepare('select source_ref from deployments where app = ? and source_ref is not null order by started_at desc limit 1')
        .get(s.name) as { source_ref: string } | undefined
      if (last?.source_ref === head) continue
      this.enqueue(s.name, 'push', 'deploy automático')
      started.push(s.name)
    }
    return started
  }

  private autoTimer: NodeJS.Timeout | undefined
  startAutoDeploy(intervalMs = 2 * 60_000) {
    this.autoTimer = setInterval(() => void this.checkAutoDeploy().catch((err) => console.warn('deploy automático:', err.message)), intervalMs)
    this.autoTimer.unref()
  }
  stopAutoDeploy() {
    clearInterval(this.autoTimer)
  }

  async redeploy(name: string, author: string) {
    await this.app(name)
    return this.enqueue(name, 'redeploy', author)
  }

  async updateEnv(name: string, env: AppEnvVar[], author: string) {
    const { meta, app } = await this.app(name)
    const dir = this.stacks.dirOf(name)
    const current = parseEnvFile(await readFile(join(dir, '.env'), 'utf8').catch(() => ''))
    const built = buildEnv(env, current)
    await writeFile(join(dir, '.env'), built.content, { mode: 0o600 })
    await this.writeMeta(dir, { ...meta, app: { ...app, spec: { ...app.spec, env: built.stored } } })
    await this.stacks.commit(author, `Altera variáveis de ${name}`, [join(dir, 'capataz.json')])
    return this.enqueue(name, 'env', author)
  }

  async remove(name: string, removeData: boolean, author: string) {
    await this.app(name)
    const dir = this.stacks.dirOf(name)
    await this.stacks.down(name, removeData)
    // Só os arquivos que existem: o lock só aparece depois de um "atualizar imagens".
    const files = ['compose.yaml', 'capataz.json', 'capataz.lock.json'].map((f) => join(dir, f)).filter(existsSync)
    for (const f of files) await rm(f, { force: true })
    await this.stacks.commit(author, `Remove o app ${name}${removeData ? ' e os dados' : ''}`, files)
    if (removeData) await rm(dir, { recursive: true, force: true })
    await this.sources.removeKeys(name)
  }

  async deployKey(name: string) {
    this.stacks.dirOf(name) // valida o nome antes de virar nome de arquivo
    return this.sources.ensureDeployKey(name, `capataz-${name}`)
  }

  // --- uploads --------------------------------------------------------------------------

  uploadPath(id: string) {
    return join(this.cfg.dataDir, 'uploads', `${id}.tar.gz`)
  }

  /** Pacotes enviados e nunca usados num app (expiram em 1 h): saem do disco. */
  purgeUploads(now = Date.now()) {
    const old = this.db.prepare('select id from uploads where expires_at < ?').all(now) as { id: string }[]
    for (const u of old) {
      rmSync(this.uploadPath(u.id), { force: true })
      this.db.prepare('delete from uploads where id = ?').run(u.id)
    }
    return old.length
  }

  registerUpload(id: string, userId: number | null, size: number) {
    const now = Date.now()
    this.db
      .prepare('insert into uploads (id, user_id, path, size_bytes, created_at, expires_at) values (?, ?, ?, ?, ?, ?)')
      .run(id, userId, this.uploadPath(id), size, now, now + 60 * 60 * 1000)
  }

  private claimUpload(id: string, userId: number | null) {
    const row = this.db.prepare('select user_id, expires_at from uploads where id = ?').get(id) as
      | { user_id: number | null; expires_at: number }
      | undefined
    if (!row || !existsSync(this.uploadPath(id))) throw new ApiFailure('not_found', 'upload não encontrado (envie de novo)')
    if (row.user_id !== userId && userId !== null) throw new ApiFailure('forbidden', 'este upload é de outro usuário')
    // Depois de usado por um app, o upload não expira mais: o redeploy recompila a partir dele.
    this.db.prepare('update uploads set expires_at = ? where id = ?').run(Number.MAX_SAFE_INTEGER, id)
  }

  // --- deploy -------------------------------------------------------------------------

  private logPath(id: string) {
    return join(this.cfg.dataDir, 'deployments', `${id}.log`)
  }

  private enqueue(app: string, reason: Deployment['reason'], author: string): string {
    if (this.running.has(app)) throw new ApiFailure('conflict', `já existe um deploy de ${app} em andamento`)
    const id = randomUUID()
    this.db
      .prepare(
        "insert into deployments (id, app, status, reason, requested_by, started_at) values (?, ?, 'queued', ?, ?, ?)",
      )
      .run(id, app, reason, author, Date.now())
    mkdirSync(join(this.cfg.dataDir, 'deployments'), { recursive: true, mode: 0o700 })
    this.running.add(app)
    this.queue = this.queue.then(() => this.runDeployment(id)).finally(() => this.running.delete(app))
    return id
  }

  /** Espera a fila acabar (testes e desligamento). */
  idle() {
    return this.queue
  }

  private set(id: string, fields: Partial<Pick<DeploymentRow, 'status' | 'source_ref' | 'image_tag' | 'error' | 'finished_at'>>) {
    const keys = Object.keys(fields)
    this.db
      .prepare(`update deployments set ${keys.map((k) => `${k} = ?`).join(', ')} where id = ?`)
      .run(...keys.map((k) => fields[k as keyof typeof fields] ?? null), id)
  }

  private async runDeployment(id: string) {
    const row = this.db.prepare('select * from deployments where id = ?').get(id) as DeploymentRow
    const log = (line: string) => {
      const time = new Date().toISOString().slice(11, 19)
      appendFileSync(this.logPath(id), redact(line).split('\n').map((l) => `[${time}] ${l}`).join('\n') + '\n', {
        mode: 0o600,
      })
    }
    try {
      const { meta, app } = await this.app(row.app)
      const spec = app.spec
      const dir = this.stacks.dirOf(row.app)
      log(`deploy ${row.reason} de ${row.app} por ${row.requested_by} · fonte: ${sourceLabel(spec.source)}`)

      let image = spec.source.type === 'image' ? spec.source.image : ''
      let sourceRef: string | null = null
      const src = join(dir, 'src')
      if (spec.source.type === 'git' || spec.source.type === 'upload') {
        this.set(id, { status: 'building' })
        if (spec.source.type === 'git') {
          sourceRef = await this.sources.fetch(row.app, spec.source.url, spec.source.branch, src, log)
          image = `capataz-${row.app}:${sourceRef.slice(0, 12)}`
        } else {
          if (row.reason === 'create' || !existsSync(src)) {
            log('extraindo o pacote enviado…')
            await this.sources.extractUpload(this.uploadPath(spec.source.uploadId), src)
          }
          sourceRef = spec.source.uploadId.slice(0, 8)
          image = `capataz-${row.app}:up-${sourceRef}-${Date.now().toString(36)}`
        }
        if (row.reason !== 'env') {
          log(`build de ${image}…`)
          await this.build(src, spec.source.context, spec.source.dockerfile, image, log)
          log('build concluído')
        } else {
          image = (await this.host.projectImages(row.app))[0]?.ref ?? image
        }
      }
      this.set(id, { source_ref: sourceRef, image_tag: image || null })

      const compose = generateCompose(spec, image, this.cfg.tailscaleIp)
      const check = await this.stacks.validateIn(dir, meta.project, dir, compose)
      if (!check.ok) throw new Error(`compose inválido: ${check.error}`)
      await this.stacks.writeFileAtomic(join(dir, 'compose.yaml'), compose)
      const commit = await this.stacks.commit(
        row.requested_by,
        `Deploy de ${row.app}${sourceRef ? ` (${sourceRef.slice(0, 12)})` : ''}`,
        [join(dir, 'compose.yaml'), join(dir, 'capataz.json')],
      )
      if (commit) log(`commit ${commit.hash.slice(0, 7)} no repositório de stacks`)

      this.set(id, { status: 'starting' })
      if (spec.source.type === 'image' && row.reason === 'redeploy') log(await this.stacks.pull(row.app))
      log((await this.stacks.up(row.app)).output)
      await this.waitHealthy(row.app, log)
      this.set(id, { status: 'healthy', finished_at: Date.now() })
      log('✓ app no ar e saudável')
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      log(`✗ ${message}`)
      this.set(id, { status: 'failed', error: redact(message).slice(0, 2000), finished_at: Date.now() })
    }
  }

  private async build(src: string, context: string, dockerfile: string, tag: string, log: (l: string) => void) {
    // Caminhos reais: um repositório com "app -> /" faria o tar levar o disco do core para dentro da imagem.
    const realSrc = await realpath(src)
    const ctx = await realpath(resolve(src, context)).catch(() => {
      throw new ApiFailure('invalid_input', `o contexto ${context} não existe no código`)
    })
    if (!inside(realSrc, ctx)) throw new ApiFailure('invalid_input', 'o contexto de build precisa ficar dentro do código')
    const df = resolve(ctx, dockerfile)
    if (!existsSync(df)) throw new Error(`não encontrei ${dockerfile} em ${context}`)
    if (!inside(ctx, await realpath(df))) throw new ApiFailure('invalid_input', 'o Dockerfile precisa ficar dentro do contexto')
    const ig = join(ctx, '.dockerignore')
    if (existsSync(ig) && (await lstat(ig)).isSymbolicLink()) throw new ApiFailure('invalid_input', '.dockerignore não pode ser um link')
    const ignore = join(ctx, '.dockerignore')
    const tar = spawn('tar', ['-c', '-C', ctx, '--exclude=./.git', ...(existsSync(ignore) ? ['-X', ignore] : []), '.'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let tarErr = ''
    tar.stderr.on('data', (d: Buffer) => (tarErr += d.toString()))
    const tarDone = new Promise<number>((res) => tar.on('close', (code) => res(code ?? 1)))
    await this.host.buildImage(tar.stdout, tag, dockerfile, log)
    if ((await tarDone) !== 0) throw new Error(`falha ao empacotar o contexto: ${tarErr.trim()}`)
  }

  private async waitHealthy(app: string, log: (l: string) => void) {
    const timeout = this.cfg.healthTimeoutMs ?? 90_000
    const poll = this.cfg.healthPollMs ?? 2000
    const deadline = Date.now() + timeout
    let stable = 0
    while (Date.now() < deadline) {
      const mine = (await this.host.listContainers(true)).filter((c) => c.stack === app)
      if (!mine.length) throw new Error('nenhum container subiu')
      const broken = mine.find(
        (c) => c.state === 'exited' || c.state === 'dead' || c.status.startsWith('Restarting') || c.health === 'unhealthy',
      )
      if (broken) {
        const tail = await this.host.logs(broken.name, 30).catch(() => '')
        if (tail) log(`últimas linhas de ${broken.name}:\n${tail}`)
        throw new Error(`${broken.name} não ficou de pé (${broken.status})`)
      }
      const ready = mine.every((c) => c.state === 'running' && c.health !== 'starting')
      stable = ready ? stable + 1 : 0
      if (stable >= 3) return
      await new Promise((r) => setTimeout(r, Math.min(poll, Math.max(0, deadline - Date.now()))))
    }
    throw new Error(`o app não ficou saudável em ${Math.round(timeout / 1000)} s`)
  }

  async log(id: string, offset: number): Promise<DeploymentLog> {
    const row = this.db.prepare('select * from deployments where id = ?').get(id) as DeploymentRow | undefined
    if (!row) throw new ApiFailure('not_found', 'deploy não encontrado')
    const path = this.logPath(id)
    let text = ''
    let next = offset
    const size = await stat(path).then((s) => s.size, () => 0)
    if (size > offset) {
      const fh = await open(path, 'r')
      try {
        const len = Math.min(LOG_CHUNK, size - offset)
        const buf = Buffer.alloc(len)
        await fh.read(buf, 0, len, offset)
        text = buf.toString('utf8')
        next = offset + len
      } finally {
        await fh.close()
      }
    }
    const deployment = toDeployment(row)
    return { deployment, log: text, offset: next, done: next >= size && (row.status === 'healthy' || row.status === 'failed') }
  }
}
