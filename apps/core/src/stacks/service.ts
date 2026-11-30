import type { ComposeCheck, ImportCandidate, StackChangeResult, StackDetail, StackSummary } from '@capataz/shared'
import { StackName } from '@capataz/shared'
import { z } from 'zod'
import { createTwoFilesPatch } from 'diff'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix, relative } from 'node:path'
import { parseDocument, parse as parseYaml } from 'yaml'
import type { HostAdapter, ServiceImage } from '../docker/host.js'
import { ApiFailure } from '../errors.js'
import { redact, redactCompose } from '../redact.js'
import { analyzeCompose, dangers } from './analyze.js'
import { Git } from './git.js'
import { run } from './run.js'

export const COMPOSE_NAMES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml']
const META = 'capataz.json'
const LOCK = 'capataz.lock.json'

/** capataz.json: o que transforma uma pasta da raiz num stack gerenciado. */
type Meta = {
  project: string
  /** null = a própria pasta do stack. */
  projectDirectory: string | null
  importedFrom: string | null
  importedAt: number
}

type Lock = { savedAt: number; images: ServiceImage[] }

const RouteSetting = z.object({ host: z.string().regex(/^[a-z0-9]([a-z0-9-]{0,40}[a-z0-9])?$/), port: z.number().int().min(1).max(65535) })
/** O capataz.json é dado: cada campo é validado na leitura, e o que não bate é ignorado (nunca vai para o Caddy). */
const StackSettingsSchema = z.object({
  snapshotInclude: z.array(z.string().max(4096)).max(20).optional().catch(undefined),
  autoUpdate: z.enum(['off', 'build', 'minor']).optional().catch(undefined),
  routes: z.array(z.unknown()).max(10).optional().catch(undefined).transform((rs) => rs?.flatMap((r) => { const p = RouteSetting.safeParse(r); return p.success ? [p.data] : [] })),
  approvedDangers: z.array(z.string().max(500)).max(200).optional().catch(undefined),
})

/** Preferências por stack, no capataz.json. */
export type StackSettings = {
  /** Perigos (privileged, montagens do host…) já aprovados por um Admin; um up com perigo novo é recusado. */
  approvedDangers?: string[]
  /** Pastas do host que também entram na cópia antes de atualizar (além das do próprio stack). */
  snapshotInclude?: string[]
  /** Atualização automática de madrugada: off, só build nova da mesma tag, ou também versão menor. */
  autoUpdate?: 'off' | 'build' | 'minor'
  /** Endereços HTTPS (Caddy) para portas do stack. */
  routes?: { host: string; port: number }[]
}

type StackRef = {
  name: string
  dir: string
  composeName: string
  composeFile: string
  project: string
  projectDirectory: string
}

function parseYamlSafe(text: string): unknown {
  try {
    return parseYaml(text)
  } catch {
    return {}
  }
}

/** Erros do compose costumam vir com o caminho do arquivo temporário; para quem lê, importa a mensagem. */
function cleanError(stderr: string) {
  return redact(stderr.replace(/\/\S*\.capataz-check-[0-9a-f]+\.yaml:?\s*/g, '').trim()).slice(0, 2000)
}

function tail(text: string, max = 6000) {
  const clean = redact(text.trim())
  return clean.length > max ? `…\n${clean.slice(-max)}` : clean
}

export class StackService {
  readonly git: Git

  constructor(
    readonly root: string,
    private readonly host: HostAdapter,
    private readonly composeBin: string,
  ) {
    this.git = new Git(root)
  }

  // --- leitura ------------------------------------------------------------------------

  private async readMeta(dir: string): Promise<Meta | null> {
    const raw = await readFile(join(dir, META), 'utf8').catch(() => null)
    return raw ? (JSON.parse(raw) as Meta) : null
  }

  private findComposeName(dir: string): string | null {
    return COMPOSE_NAMES.find((n) => existsSync(join(dir, n))) ?? null
  }

  private async ref(name: string): Promise<StackRef> {
    if (!StackName.safeParse(name).success) throw new ApiFailure('invalid_input', `nome de stack inválido: ${name}`)
    const dir = join(this.root, name)
    const meta = await this.readMeta(dir)
    const composeName = this.findComposeName(dir)
    if (!meta || !composeName) throw new ApiFailure('not_found', `stack "${name}" não encontrado`)
    // O capataz.json é dado: um projeto com o nome do painel, ou uma base em "/", nunca vale.
    if (typeof meta.project !== 'string' || /^capataz([-_]|$)/.test(meta.project) || !/^[a-z0-9][a-z0-9_-]*$/.test(meta.project)) {
      throw new ApiFailure('forbidden', `o stack ${name} declara um projeto inválido ou reservado (${String(meta.project)})`)
    }
    if (meta.projectDirectory !== null && (typeof meta.projectDirectory !== 'string' || !meta.projectDirectory.startsWith('/') || posix.normalize(meta.projectDirectory) === '/')) {
      throw new ApiFailure('forbidden', `o stack ${name} declara uma pasta-base inválida`)
    }
    return {
      name,
      dir,
      composeName,
      composeFile: join(dir, composeName),
      project: meta.project,
      projectDirectory: meta.projectDirectory ?? dir,
    }
  }

  private compose(ref: Pick<StackRef, 'project' | 'projectDirectory'>, file: string, args: string[]) {
    return run(
      this.composeBin,
      ['-p', ref.project, '-f', file, '--project-directory', ref.projectDirectory, ...args],
      { timeoutMs: 15 * 60 * 1000 },
    )
  }

  private async stackDirs(): Promise<string[]> {
    if (!existsSync(this.root)) return []
    const entries = await readdir(this.root, { withFileTypes: true })
    return entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort()
  }

  async list(): Promise<StackSummary[]> {
    const projects = new Map((await this.host.listProjects()).map((p) => [p.project, p]))
    const out: StackSummary[] = []
    for (const name of await this.stackDirs()) {
      const ref = await this.ref(name).catch(() => null)
      if (!ref) continue
      const text = await readFile(ref.composeFile, 'utf8')
      const doc = parseYamlSafe(text) as { services?: Record<string, unknown> }
      const p = projects.get(ref.project)
      out.push({
        name,
        project: ref.project,
        dir: ref.dir,
        composeFile: ref.composeFile,
        projectDirectory: ref.projectDirectory,
        services: Object.keys(doc?.services ?? {}),
        running: p?.running ?? 0,
        total: p?.total ?? 0,
        lastCommit: (await this.git.log(name, 1))[0] ?? null,
        issues: analyzeCompose(doc, this.ctxOf(ref)),
      })
    }
    return out
  }

  async read(name: string, canWrite: boolean): Promise<StackDetail> {
    const summary = (await this.list()).find((s) => s.name === name)
    if (!summary) throw new ApiFailure('not_found', `stack "${name}" não encontrado`)
    const text = await readFile(summary.composeFile, 'utf8')
    return {
      ...summary,
      compose: canWrite ? text : redactCompose(text),
      composeRedacted: !canWrite,
      history: await this.git.log(name, 30),
    }
  }

  // --- validação ------------------------------------------------------------------------

  /** Roda `docker compose config` sobre um texto, numa pasta-base qualquer (caminhos relativos e .env valem). */
  async validateIn(dir: string, project: string, projectDirectory: string, text: string) {
    const tmp = join(dir, `.capataz-check-${randomBytes(6).toString('hex')}.yaml`)
    await writeFile(tmp, text, { mode: 0o600 })
    try {
      const r = await this.compose({ project, projectDirectory }, tmp, ['config', '--format', 'json'])
      return r.code === 0
        ? { ok: true as const, doc: JSON.parse(r.stdout) as unknown }
        : { ok: false as const, error: cleanError(r.stderr) }
    } finally {
      await rm(tmp, { force: true })
    }
  }

  private resolve(ref: StackRef, text: string) {
    return this.validateIn(ref.dir, ref.project, ref.projectDirectory, text)
  }

  /** Troca, num texto, cada valor do .env do stack (de 4+ caracteres) por um marcador. */
  private async envScrubber(ref: StackRef) {
    const raw = await readFile(join(ref.projectDirectory, '.env'), 'utf8').catch(() => '')
    const values = raw
      .split('\n')
      .map((l) => l.replace(/^\s*export\s+/, '').match(/^\s*[\w.-]+\s*=\s*(.*)$/)?.[1]?.trim().replace(/^(['"])(.*)\1$/, '$2') ?? '')
      .filter((v) => v.length >= 4)
      .sort((a, b) => b.length - a.length)
    return (text: string) => values.reduce((t, v) => t.split(v).join('«valor do .env»'), text)
  }

  private ctxOf(ref: Pick<StackRef, 'projectDirectory'>) {
    return { stacksRoot: this.root, projectDir: ref.projectDirectory }
  }

  /** Perigos de um compose resolvido (variáveis, merge keys, extends e include aplicados pelo docker compose). */
  private async dangersOf(ref: StackRef, text: string) {
    const r = await this.resolve(ref, text)
    return dangers(analyzeCompose(r.ok ? r.doc : parseYamlSafe(text), this.ctxOf(ref)))
  }

  async currentDangers(name: string) {
    const ref = await this.ref(name)
    return this.dangersOf(ref, await readFile(ref.composeFile, 'utf8'))
  }

  /** Perigos do compose de um commit (para o rollback dizer o que volta). */
  async dangersAt(name: string, commitish: string) {
    const ref = await this.ref(name)
    const hash = await this.git.resolve(commitish).catch(() => null)
    const text = hash ? await this.git.show(hash, `${name}/${ref.composeName}`) : null
    return text === null ? [] : this.dangersOf(ref, text)
  }

  /** Perigos de um compose que ainda não está num stack (assistente de app), com o .env que ele vai ter. */
  async dangersOfNew(name: string, compose: string, envContent: string) {
    StackName.parse(name)
    const dir = await mkdtemp(join(tmpdir(), 'capataz-analise-'))
    try {
      await writeFile(join(dir, 'compose.yaml'), compose, { mode: 0o600 })
      await writeFile(join(dir, '.env'), envContent, { mode: 0o600 })
      const r = await this.compose({ project: name, projectDirectory: dir }, join(dir, 'compose.yaml'), ['config', '--format', 'json'])
      const doc = r.code === 0 ? (JSON.parse(r.stdout) as unknown) : parseYamlSafe(compose)
      return dangers(analyzeCompose(doc, { stacksRoot: this.root, projectDir: join(this.root, name) }))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  /** Perigos de um projeto a importar (o compose dele resolvido na pasta-base dele). */
  async importDangers(cand: ImportCandidate, override?: string) {
    const text = override ?? (await readFile(cand.composeFile, 'utf8').catch(() => null))
    if (text === null) return []
    const dir = await mkdtemp(join(tmpdir(), 'capataz-analise-'))
    try {
      const file = join(dir, 'compose.yaml')
      await writeFile(file, text, { mode: 0o600 })
      const r = await this.compose({ project: cand.project, projectDirectory: cand.projectDirectory }, file, ['config', '--format', 'json'])
      const doc = r.code === 0 ? (JSON.parse(r.stdout) as unknown) : parseYamlSafe(text)
      return dangers(analyzeCompose(doc, { stacksRoot: this.root, projectDir: cand.projectDirectory }))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  /** Grava como aprovados os perigos que o compose tem agora (depois de um Admin aprovar ou de um caminho sem perigo novo). */
  async approveDangers(name: string, author: string) {
    const now = await this.currentDangers(name)
    const before = (await this.settings(name)).approvedDangers
    if (before && before.length === now.length && before.every((d) => now.includes(d))) return
    await this.updateSettings(name, { approvedDangers: now }, author, `Perigos aprovados em ${name}: ${now.length ? now.join('; ') : 'nenhum'}`)
  }

  /**
   * Antes de todo `up`: o compose resolvido não pode ter perigo que nenhum Admin aprovou. Pega o que
   * mudou por fora do editor (um .env, um arquivo trocado) e o que o caminho de origem não checou.
   */
  private async gate(ref: StackRef) {
    const now = await this.dangersOf(ref, await readFile(ref.composeFile, 'utf8'))
    const approved = (await this.settings(ref.name)).approvedDangers
    if (approved === undefined) {
      // Stack de antes desta regra: o que já roda vira o ponto de partida (foi importado com confirmação).
      await this.updateSettings(ref.name, { approvedDangers: now }, 'capataz', `Registra os perigos que ${ref.name} já tinha`)
      return
    }
    const extra = now.filter((d) => !approved.includes(d))
    if (extra.length) {
      throw new ApiFailure(
        'forbidden',
        `${ref.name} passou a ter algo que nenhum Admin aprovou: ${extra.join('; ')}. Salve o compose pelo editor do stack para pedir a aprovação.`,
      )
    }
  }

  /** Pasta de um stack (existindo ou não), já validando o nome. */
  /** Pasta, projeto e base de caminhos de um stack (para quem precisa olhar os dados dele). */
  async info(name: string) {
    const r = await this.ref(name)
    return { name: r.name, dir: r.dir, project: r.project, projectDirectory: r.projectDirectory, composeFile: r.composeFile }
  }

  /** docker compose stop/start do stack (para copiar dados com o app parado). */
  async stopStack(name: string) {
    const ref = await this.ref(name)
    const r = await this.compose(ref, ref.composeFile, ['stop'])
    if (r.code !== 0) throw new ApiFailure('conflict', `docker compose stop falhou: ${tail(r.stderr || r.stdout, 800)}`)
  }

  async startStack(name: string) {
    const ref = await this.ref(name)
    const r = await this.compose(ref, ref.composeFile, ['start'])
    if (r.code !== 0) throw new ApiFailure('conflict', `docker compose start falhou: ${tail(r.stderr || r.stdout, 800)}`)
  }

  /** Preferências do stack guardadas no capataz.json (versionadas). Preserva o que outros gravaram (ex.: app). */
  async settings(name: string): Promise<StackSettings> {
    const ref = await this.ref(name)
    let raw: { settings?: unknown } = {}
    try {
      raw = JSON.parse((await readFile(join(ref.dir, META), 'utf8').catch(() => '{}')) || '{}')
    } catch {
      return {}
    }
    const p = StackSettingsSchema.safeParse(raw.settings ?? {})
    return p.success ? (p.data as StackSettings) : {}
  }

  async updateSettings(name: string, patch: Partial<StackSettings>, author: string, message: string) {
    const ref = await this.ref(name)
    const raw = JSON.parse((await readFile(join(ref.dir, META), 'utf8').catch(() => '{}')) || '{}') as Record<string, unknown>
    await this.git.ensureRepo()
    const next = { ...raw, settings: { ...((raw.settings as StackSettings | undefined) ?? {}), ...patch } }
    await this.writeAtomic(join(ref.dir, META), JSON.stringify(next, null, 2) + '\n')
    await this.git.commitAs(author, message, [this.rel(join(ref.dir, META))])
    return next.settings as StackSettings
  }

  /** Imagens guardadas como ponto de volta (capataz.lock.json de cada stack): id → stacks. */
  async lockedImages(): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>()
    for (const name of await this.stackDirs()) {
      const raw = await readFile(join(this.root, name, LOCK), 'utf8').catch(() => null)
      if (!raw) continue
      for (const img of (JSON.parse(raw) as Lock).images) if (img.id) out.set(img.id, [...new Set([...(out.get(img.id) ?? []), name])])
    }
    return out
  }

  dirOf(name: string) {
    if (!StackName.safeParse(name).success) throw new ApiFailure('invalid_input', `nome de stack inválido: ${name}`)
    return join(this.root, name)
  }

  async down(name: string, removeVolumes: boolean): Promise<string> {
    const ref = await this.ref(name)
    const r = await this.compose(ref, ref.composeFile, ['down', ...(removeVolumes ? ['--volumes'] : [])])
    if (r.code !== 0) throw new ApiFailure('conflict', `docker compose down falhou: ${tail(r.stderr || r.stdout, 1500)}`)
    return tail(r.stdout + r.stderr)
  }

  async pull(name: string): Promise<string> {
    const ref = await this.ref(name)
    const r = await this.compose(ref, ref.composeFile, ['pull'])
    if (r.code !== 0) throw new ApiFailure('conflict', `docker compose pull falhou: ${tail(r.stderr, 1500)}`)
    return tail(r.stdout + r.stderr)
  }

  async writeFileAtomic(path: string, content: string) {
    await this.writeAtomic(path, content)
  }

  async commit(author: string, message: string, absPaths: string[]) {
    await this.git.ensureRepo()
    return this.git.commitAs(author, message, absPaths.map((p) => this.rel(p)))
  }

  async check(name: string, proposed: string): Promise<ComposeCheck> {
    const ref = await this.ref(name)
    const current = await readFile(ref.composeFile, 'utf8')
    const [before, after] = await Promise.all([this.resolve(ref, current), this.resolve(ref, proposed)])
    const issues0 = analyzeCompose(after.ok ? after.doc : parseYamlSafe(proposed), this.ctxOf(ref))
    const old = new Set(dangers(analyzeCompose(before.ok ? before.doc : parseYamlSafe(current), this.ctxOf(ref))))
    // O compose resolvido traz valores do .env: as mensagens nunca devolvem esses valores (quem só checa não lê o .env).
    const scrub = await this.envScrubber(ref)
    const issues = issues0.map((i) => ({ ...i, message: scrub(i.message) }))
    return {
      valid: after.ok,
      errors: after.ok ? [] : [scrub(after.error)],
      issues,
      diff: createTwoFilesPatch(ref.composeName, ref.composeName, current, proposed, 'atual', 'proposto'),
      introducedDangers: dangers(issues).filter((d) => !old.has(d)),
    }
  }

  // --- mudanças -----------------------------------------------------------------------

  private async writeAtomic(path: string, content: string) {
    const tmp = `${path}.capataz-tmp`
    await writeFile(tmp, content)
    await rename(tmp, path)
  }

  private rel(path: string) {
    return relative(this.root, path)
  }

  async save(name: string, proposed: string, message: string | undefined, apply: boolean, author: string) {
    const check = await this.check(name, proposed)
    if (!check.valid) throw new ApiFailure('invalid_input', `compose inválido: ${check.errors.join('; ')}`)
    const ref = await this.ref(name)
    await this.git.ensureRepo()
    await this.writeAtomic(ref.composeFile, proposed)
    const commit = await this.git.commitAs(author, message?.trim() || `Edita ${name} pelo painel`, [this.rel(ref.composeFile)])
    // Chegou aqui: ou não havia perigo novo, ou um Admin aprovou a confirmação.
    await this.approveDangers(name, author)
    const output = apply ? await this.upRef(ref) : ''
    return { commit, output } satisfies StackChangeResult
  }

  private async upRef(ref: StackRef) {
    await this.gate(ref)
    const r = await this.compose(ref, ref.composeFile, ['up', '-d'])
    if (r.code !== 0) throw new ApiFailure('conflict', `docker compose up falhou: ${tail(r.stderr || r.stdout, 1500)}`)
    return tail(r.stdout + r.stderr)
  }

  async up(name: string): Promise<StackChangeResult> {
    return { commit: null, output: await this.upRef(await this.ref(name)) }
  }

  /** O que o `up` faria agora, sem fazer (usado antes de importar e no deploy). */
  async plan(name: string): Promise<string> {
    const ref = await this.ref(name)
    const r = await run(
      this.composeBin,
      ['--dry-run', '-p', ref.project, '-f', ref.composeFile, '--project-directory', ref.projectDirectory, 'up', '-d'],
      { timeoutMs: 120_000 },
    )
    return tail(r.stdout + r.stderr)
  }

  private async writeLock(ref: StackRef, images: ServiceImage[]) {
    const lock: Lock = { savedAt: Date.now(), images: images.filter((i) => i.id) }
    await this.writeAtomic(join(ref.dir, LOCK), JSON.stringify(lock, null, 2) + '\n')
  }

  /** Espera da saúde depois de uma atualização (testes encurtam). */
  healthTimeoutMs = 90_000
  healthPollMs = 3_000

  /** Antes de mudar imagem: grava os ids exatos em uso e commita. Devolve o commit para onde voltar. */
  private async recordBefore(ref: StackRef, name: string, author: string) {
    await this.git.ensureRepo()
    const images = await this.host.projectImages(ref.project)
    await this.writeLock(ref, images)
    const c = await this.git.commitAs(author, `Registra imagens de ${name} antes de atualizar`, [this.rel(join(ref.dir, LOCK))])
    const hash = c?.hash ?? (await this.git.head())
    if (!hash) throw new ApiFailure('conflict', 'o repo de stacks não tem commits para servir de ponto de volta')
    return { images, commit: hash }
  }

  /**
   * Troca a imagem de um serviço no compose (ex.: jellyfin 10.10.7 → 10.11.2), preservando o resto do arquivo.
   * Baixa antes de mexer: se o pull falhar, nada muda. Devolve também o commit para onde voltar.
   */
  /** Confere se dá para trocar a imagem (antes de copiar dados ou mexer em qualquer coisa). */
  async checkSetImage(name: string, service: string, image: string) {
    const ref = await this.ref(name)
    const original = await readFile(ref.composeFile, 'utf8')
    const doc = parseDocument(original)
    const current = doc.getIn(['services', service, 'image'])
    if (!doc.hasIn(['services', service])) throw new ApiFailure('not_found', `o stack ${name} não tem o serviço ${service}`)
    if (typeof current !== 'string') throw new ApiFailure('invalid_input', `o serviço ${service} não tem "image" no compose (é build local?)`)
    if (current.includes('${')) throw new ApiFailure('invalid_input', `a imagem de ${service} vem de uma variável (${current}); edite o compose ou o .env`)
    if (current === image) {
      throw new ApiFailure('conflict', `o compose de ${name} já pede ${image}, mas não foi aplicado: use "Aplicar" no stack (ou volte o compose)`)
    }
    return { ref, original, doc, current }
  }

  async setImage(name: string, service: string, image: string, author: string): Promise<{ result: StackChangeResult; before: string }> {
    const { ref, original, doc, current } = await this.checkSetImage(name, service, image)
    doc.setIn(['services', service, 'image'], image)
    const proposed = doc.toString()
    const check = await this.check(name, proposed)
    if (!check.valid) throw new ApiFailure('invalid_input', `compose inválido: ${check.errors.join('; ')}`)

    const before = await this.recordBefore(ref, name, author)
    await this.writeAtomic(ref.composeFile, proposed)
    const pull = await this.compose(ref, ref.composeFile, ['pull', service])
    if (pull.code !== 0) {
      await this.writeAtomic(ref.composeFile, original)
      throw new ApiFailure('conflict', `não consegui baixar ${image}: ${tail(pull.stderr || pull.stdout, 800)}`)
    }
    const commit = await this.git.commitAs(author, `Atualiza ${service} de ${name}: ${current} → ${image}`, [this.rel(ref.composeFile)])
    const up = await this.upRef(ref)
    await this.writeLock(ref, await this.host.projectImages(ref.project))
    await this.git.commitAs(author, `Registra imagens de ${name} depois de atualizar`, [this.rel(join(ref.dir, LOCK))])
    return { result: { commit, output: tail(`${pull.stderr}\n${up}`) }, before: before.commit }
  }

  /**
   * Depois de atualizar: todos os containers do stack rodando e sem healthcheck falhando.
   * "Exited (0)" conta como ok (tarefa de inicialização que terminou).
   */
  async waitHealthy(name: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    const ref = await this.ref(name)
    const deadline = Date.now() + this.healthTimeoutMs
    for (;;) {
      const cs = (await this.host.listContainers(true)).filter((c) => c.stack === ref.project)
      const bad = cs.find(
        (c) =>
          c.health === 'unhealthy' || c.status.startsWith('Restarting') || (c.state !== 'running' && !/^Exited \(0\)/.test(c.status)),
      )
      const starting = cs.find((c) => c.health === 'starting')
      if (cs.length && !bad && !starting) return { ok: true }
      const reason = bad ? `${bad.name}: ${bad.status}` : starting ? `${starting.name}: healthcheck ainda iniciando` : 'nenhum container do stack subiu'
      if (Date.now() >= deadline) return { ok: false, reason }
      await new Promise((r) => setTimeout(r, this.healthPollMs))
    }
  }

  async updateImagesTracked(name: string, author: string): Promise<{ result: StackChangeResult; before: string }> {
    const ref = await this.ref(name)
    const before = await this.recordBefore(ref, name, author)
    const result = await this.pullAndUp(ref, name, author, before.images)
    return { result, before: before.commit }
  }

  async updateImages(name: string, author: string): Promise<StackChangeResult> {
    return (await this.updateImagesTracked(name, author)).result
  }

  private async pullAndUp(ref: StackRef, name: string, author: string, before: ServiceImage[]): Promise<StackChangeResult> {
    const pull = await this.compose(ref, ref.composeFile, ['pull'])
    if (pull.code !== 0) throw new ApiFailure('conflict', `docker compose pull falhou: ${tail(pull.stderr, 1500)}`)
    const up = await this.upRef(ref)

    const after = await this.host.projectImages(ref.project)
    const changed = after.filter((a) => before.find((b) => b.service === a.service)?.id !== a.id).map((a) => a.service)
    await this.writeLock(ref, after)
    const commit = await this.git.commitAs(
      author,
      changed.length ? `Atualiza imagens de ${name}: ${changed.join(', ')}` : `Imagens de ${name} já estavam atualizadas`,
      [this.rel(join(ref.dir, LOCK))],
    )
    return { commit, output: tail(`${pull.stderr}\n${up}`) }
  }

  async rollback(name: string, commitish: string, author: string): Promise<StackChangeResult> {
    const ref = await this.ref(name)
    const hash = await this.git.resolve(commitish).catch(() => {
      throw new ApiFailure('invalid_input', `commit ${commitish} não existe`)
    })
    if (!(await this.git.log(name, 500)).some((c) => c.hash === hash)) {
      throw new ApiFailure('invalid_input', `o commit ${hash.slice(0, 7)} não é do stack ${name}`)
    }
    const compose = await this.git.show(hash, `${name}/${ref.composeName}`)
    if (compose === null) throw new ApiFailure('invalid_input', `o commit ${hash.slice(0, 7)} não tem ${ref.composeName}`)
    const lockText = await this.git.show(hash, `${name}/${LOCK}`)

    await this.writeAtomic(ref.composeFile, compose)
    const paths = [this.rel(ref.composeFile)]
    const notes: string[] = []
    if (lockText) {
      await this.writeAtomic(join(ref.dir, LOCK), lockText)
      paths.push(this.rel(join(ref.dir, LOCK)))
      // Volta as tags para as imagens exatas daquela versão (elas continuam no disco até um prune).
      const lock = JSON.parse(lockText) as Lock
      const current = await this.host.projectImages(ref.project)
      for (const img of lock.images) {
        if (current.find((c) => c.service === img.service)?.id === img.id) continue
        await this.host.tagImage(img.id, img.ref).then(
          () => notes.push(`${img.service}: ${img.ref} → ${img.id.slice(7, 19)}`),
          () => notes.push(`${img.service}: imagem ${img.id.slice(7, 19)} não existe mais (foi removida); mantida a atual`),
        )
      }
    }
    const commit = await this.git.commitAs(author, `Volta ${name} para ${hash.slice(0, 7)}`, paths)
    await this.approveDangers(name, author) // a confirmação do rollback lista (e exige Admin para) perigo que volta
    const output = await this.upRef(ref)
    return { commit, output: [...notes, output].filter(Boolean).join('\n') }
  }

  // --- importação ---------------------------------------------------------------------

  async candidates(): Promise<ImportCandidate[]> {
    const projects = await this.host.listProjects()
    const managed = new Set((await this.list()).map((s) => s.project))
    const out: ImportCandidate[] = []
    const seen = new Set<string>()

    for (const name of await this.stackDirs()) {
      const dir = join(this.root, name)
      const composeName = this.findComposeName(dir)
      if (!composeName || existsSync(join(dir, META))) continue
      const composeFile = join(dir, composeName)
      const p = projects.find((x) => x.configFiles.includes(composeFile))
      if (p?.protected) continue
      const project = p?.project ?? name
      if (managed.has(project)) continue
      seen.add(project)
      out.push({
        project,
        kind: 'in-place',
        composeFile,
        targetDir: dir,
        projectDirectory: p?.workingDir ?? dir,
        running: p?.running ?? 0,
        services: p?.services ?? [],
        note: p ? null : 'nenhum container rodando deste compose',
      })
    }

    for (const p of projects) {
      if (p.protected || managed.has(p.project) || seen.has(p.project)) continue
      const composeFile = p.configFiles[0]
      if (!composeFile || composeFile.startsWith(`${this.root}/`)) continue
      const preferred = join(this.root, p.project)
      const targetDir = existsSync(preferred) ? join(this.root, `${p.project}-stack`) : preferred
      const workingVisible = p.workingDir !== null && existsSync(p.workingDir)
      out.push({
        project: p.project,
        kind: 'copy',
        composeFile,
        targetDir,
        projectDirectory: workingVisible ? p.workingDir! : targetDir,
        running: p.running,
        services: p.services,
        note: workingVisible
          ? `o compose é copiado para ${targetDir}; caminhos relativos continuam valendo a partir de ${p.workingDir}`
          : `o core não enxerga ${p.workingDir ?? 'a pasta original'}: importe pela CLI (--compose-stdin); a base passa a ser ${targetDir}`,
      })
    }
    return out
  }

  async import(project: string, composeOverride: string | undefined, author: string): Promise<StackSummary> {
    const cand = (await this.candidates()).find((c) => c.project === project)
    if (!cand) throw new ApiFailure('not_found', `projeto "${project}" não está disponível para importar`)
    await this.git.ensureRepo()
    const name = cand.targetDir.slice(this.root.length + 1)
    const meta: Meta = {
      project,
      projectDirectory: cand.projectDirectory === cand.targetDir ? null : cand.projectDirectory,
      importedFrom: cand.kind === 'copy' ? cand.composeFile : null,
      importedAt: Date.now(),
    }

    let composePath = cand.composeFile
    if (cand.kind === 'copy') {
      const text =
        composeOverride ??
        (await readFile(cand.composeFile, 'utf8').catch(() => {
          throw new ApiFailure(
            'invalid_input',
            `o core não consegue ler ${cand.composeFile}; importe pela CLI: capataz stacks import ${project} --compose-stdin < ${cand.composeFile}`,
          )
        }))
      await mkdir(cand.targetDir, { recursive: true })
      composePath = join(cand.targetDir, 'compose.yaml')
      await this.writeAtomic(composePath, text)
    }
    // Os perigos que o projeto já tem ficam aprovados no próprio import (a confirmação exige Admin se houver algum).
    const approved = await this.importDangers(cand, composeOverride)
    await this.writeAtomic(join(cand.targetDir, META), JSON.stringify({ ...meta, settings: { approvedDangers: approved } }, null, 2) + '\n')
    await this.git.commitAs(author, `Importa ${project} como stack ${name}`, [
      this.rel(composePath),
      this.rel(join(cand.targetDir, META)),
    ])
    const summary = (await this.list()).find((s) => s.name === name)
    if (!summary) throw new Error(`importado, mas o stack ${name} não apareceu na lista`)
    return summary
  }
}
