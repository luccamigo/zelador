import type { SourceManager } from '../apps/source.js'
import { classifyGitUrl } from '../apps/source.js'
import type { Db } from '../db.js'
import { redact } from '../redact.js'
import { GIT_SAFE, GIT_SAFE_ENV } from './git.js'
import { run } from './run.js'
import type { StackService } from './service.js'

/** Nome da chave no cofre de deploy keys. O "_" não é válido em nome de stack: nunca colide com um app. */
export const STACKS_KEY = '_stacks-remote'
const SETTING = 'stacks_push'

export type PushState = { sha: string | null; at: number | null; ok: boolean | null; error: string | null }

/**
 * Cópia do repo de stacks num repositório privado (ex.: GitHub), para o histórico dos composes
 * sobreviver ao servidor. Só composes e capataz.json vão no git (os .env ficam de fora pelo .gitignore).
 * Push simples (nunca --force): se o remoto divergir, falha e vira alerta, sem apagar nada lá.
 */
export class StacksRemote {
  private timer: NodeJS.Timeout | undefined
  private running: Promise<PushState> | null = null

  constructor(
    private readonly db: Db,
    private readonly stacks: StackService,
    private readonly sources: SourceManager,
    readonly url: string,
    private readonly opts: { allowFile?: boolean; branch?: string } = {},
  ) {
    classifyGitUrl(url, opts.allowFile)
  }

  state(): PushState {
    const row = this.db.prepare('select value_json from settings where key = ?').get(SETTING) as { value_json: string } | undefined
    return row ? (JSON.parse(row.value_json) as PushState) : { sha: null, at: null, ok: null, error: null }
  }

  private save(s: PushState) {
    this.db
      .prepare('insert into settings (key, value_json) values (?, ?) on conflict(key) do update set value_json = excluded.value_json')
      .run(SETTING, JSON.stringify(s))
  }

  /** Chave pública para cadastrar no GitHub como deploy key **com escrita**. Cria na primeira vez. */
  publicKey() {
    return this.sources.ensureDeployKey(STACKS_KEY, 'capataz-stacks')
  }

  async existingPublicKey() {
    return this.sources.deployKey(STACKS_KEY)
  }

  /** Empurra o HEAD se ele mudou desde o último push bem-sucedido. Uma execução por vez. */
  sync(now = Date.now()): Promise<PushState> {
    this.running ??= this.doSync(now).finally(() => {
      this.running = null
    })
    return this.running
  }

  private async doSync(now: number): Promise<PushState> {
    const head = await this.stacks.git.head()
    const prev = this.state()
    if (!head || (prev.ok && prev.sha === head)) return prev
    let next: PushState
    try {
      const kind = classifyGitUrl(this.url, this.opts.allowFile)
      const env = { GIT_TERMINAL_PROMPT: '0', ...(kind === 'ssh' ? await this.sources.sshEnv(STACKS_KEY) : {}) }
      const r = await run('git', [...GIT_SAFE, 'push', '--porcelain', this.url, `HEAD:refs/heads/${this.opts.branch ?? 'main'}`], {
        cwd: this.stacks.root,
        env: { ...GIT_SAFE_ENV, ...env },
        timeoutMs: 120_000,
      })
      next =
        r.code === 0
          ? { sha: head, at: now, ok: true, error: null }
          : { sha: head, at: now, ok: false, error: redact((r.stderr || r.stdout).trim()).slice(-500) }
    } catch (err) {
      next = { sha: head, at: now, ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    this.save(next)
    return next
  }

  /** A cada 5 min confere se há commit novo; o push só acontece quando há. */
  start(intervalMs = 5 * 60_000) {
    const tick = () => void this.sync().catch((err) => console.warn('push dos stacks:', err.message))
    tick()
    this.timer = setInterval(tick, intervalMs)
    this.timer.unref()
  }

  stop() {
    clearInterval(this.timer)
  }
}
