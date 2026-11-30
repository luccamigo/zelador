import type { Commit } from '@capataz/shared'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { run } from './run.js'

// Na raiz de stacks moram também os dados dos apps (configs, SQLite...). O git versiona SÓ os composes
// e os metadados do Capataz; o resto (inclusive .env) fica de fora por padrão.
const GITIGNORE = `# Gerado pelo Capataz: versiona só composes e metadados, nunca dados nem .env.
/*
!/.gitignore
!/*/
/*/*
!/*/compose.yaml
!/*/compose.yml
!/*/docker-compose.yml
!/*/docker-compose.yaml
!/*/capataz.json
!/*/capataz.lock.json
`

const SEP = '\x1f'

/** Nada do repositório roda comando: sem fsmonitor, hooks, filtros de atributo nem config do sistema. */
export const GIT_SAFE = ['-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.attributesFile=/dev/null']
export const GIT_SAFE_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1' }

export class Git {
  constructor(private readonly root: string) {}

  private async git(args: string[], env: NodeJS.ProcessEnv = {}) {
    const r = await run('git', [...GIT_SAFE, ...args], {
      cwd: this.root,
      env: { ...GIT_SAFE_ENV, ...env },
      timeoutMs: 60_000,
    })
    if (r.code !== 0) throw new Error(`git ${args[0]}: ${r.stderr.trim() || r.stdout.trim()}`)
    return r.stdout
  }

  async ensureRepo() {
    if (existsSync(join(this.root, '.git'))) return
    await this.git(['init', '-q', '-b', 'main'])
    await writeFile(join(this.root, '.gitignore'), GITIGNORE)
    await this.git(['add', '.gitignore'])
    await this.commitAs('capataz', 'Inicia o repositório de stacks')
  }

  /** Commit com o usuário do painel como autor. Devolve null se não havia nada para commitar. */
  async commitAs(author: string, message: string, paths: string[] = []): Promise<Commit | null> {
    if (paths.length) await this.git(['add', '--', ...paths])
    const staged = await run('git', [...GIT_SAFE, 'diff', '--cached', '--quiet'], { cwd: this.root, env: GIT_SAFE_ENV })
    if (staged.code === 0) return null
    const who = author.replace(/[<>\n]/g, '')
    await this.git(['commit', '-q', '-m', message], {
      GIT_AUTHOR_NAME: who,
      GIT_AUTHOR_EMAIL: `${who}@capataz`,
      GIT_COMMITTER_NAME: 'capataz',
      GIT_COMMITTER_EMAIL: 'capataz@capataz',
    })
    return (await this.log(undefined, 1))[0] ?? null
  }

  async log(path?: string, limit = 20): Promise<Commit[]> {
    if (!existsSync(join(this.root, '.git'))) return []
    const out = await this.git([
      'log',
      `-n${limit}`,
      `--format=%H${SEP}%an${SEP}%at${SEP}%s`,
      ...(path ? ['--', path] : []),
    ]).catch(() => '')
    return out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [hash = '', author = '', at = '0', message = ''] = line.split(SEP)
        return { hash, author, at: Number(at) * 1000, message }
      })
  }

  async head(): Promise<string | null> {
    return this.git(['rev-parse', 'HEAD'])
      .then((s) => s.trim())
      .catch(() => null)
  }

  /** Conteúdo de um arquivo num commit, ou null se ele não existia lá. */
  async show(commit: string, path: string): Promise<string | null> {
    const r = await run('git', [...GIT_SAFE, 'show', `${commit}:${path}`], { cwd: this.root, env: GIT_SAFE_ENV })
    return r.code === 0 ? r.stdout : null
  }

  async resolve(commit: string): Promise<string> {
    return (await this.git(['rev-parse', '--verify', `${commit}^{commit}`])).trim()
  }
}
