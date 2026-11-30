import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ApiFailure } from '../errors.js'
import { GIT_SAFE, GIT_SAFE_ENV } from '../stacks/git.js'
import { run } from '../stacks/run.js'

// Chave de host do GitHub (publicada em docs.github.com): sem ela, o primeiro clone confiaria em
// qualquer servidor que respondesse em github.com.
const GITHUB_HOST_KEY =
  'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl'

const HTTPS_URL = /^https:\/\/[A-Za-z0-9.-]+(:\d+)?\/[\w.\-/~%]+$/
const GITHUB_SSH = /^(git@github\.com:|ssh:\/\/git@github\.com\/)[\w.-]+\/[\w.-]+?(\.git)?$/
const FILE_URL = /^file:\/\/\/[\w.\-/]+$/

const MAX_EXTRACTED_BYTES = 4e9

export type GitUrlKind = 'https' | 'ssh' | 'file'

/** Só formatos conhecidos: nada que comece com "-" chega ao git como opção. */
export function classifyGitUrl(url: string, allowFile = false): GitUrlKind {
  if (HTTPS_URL.test(url)) return 'https'
  if (GITHUB_SSH.test(url)) return 'ssh'
  if (allowFile && FILE_URL.test(url)) return 'file'
  throw new ApiFailure('invalid_input', 'URL de repositório inválida: use https://… (público) ou git@github.com:dono/repo.git (privado, com deploy key)')
}

export class SourceManager {
  constructor(
    private readonly dataDir: string,
    private readonly allowFileUrls = false,
  ) {}

  validateUrl(url: string): GitUrlKind {
    return classifyGitUrl(url, this.allowFileUrls)
  }

  private keyPath(app: string) {
    return join(this.dataDir, 'keys', app)
  }

  async ensureDeployKey(app: string, comment: string): Promise<string> {
    const key = this.keyPath(app)
    if (!existsSync(key)) {
      await mkdir(join(this.dataDir, 'keys'), { recursive: true, mode: 0o700 })
      const r = await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', key])
      if (r.code !== 0) throw new Error(`ssh-keygen falhou: ${r.stderr.trim()}`)
      await chmod(key, 0o600)
    }
    return (await readFile(`${key}.pub`, 'utf8')).trim()
  }

  async deployKey(app: string): Promise<string | null> {
    return readFile(`${this.keyPath(app)}.pub`, 'utf8')
      .then((s) => s.trim())
      .catch(() => null)
  }

  async removeKeys(app: string) {
    await rm(this.keyPath(app), { force: true })
    await rm(`${this.keyPath(app)}.pub`, { force: true })
  }

  async sshEnv(app: string): Promise<NodeJS.ProcessEnv> {
    const knownHosts = join(this.dataDir, 'known_hosts')
    await writeFile(knownHosts, GITHUB_HOST_KEY + '\n', { mode: 0o600 })
    const key = this.keyPath(app)
    if (!existsSync(key)) {
      throw new ApiFailure('invalid_input', 'repositório por SSH precisa de deploy key: gere a chave e cadastre no GitHub antes')
    }
    return {
      GIT_SSH_COMMAND: `ssh -i ${key} -o IdentitiesOnly=yes -o UserKnownHostsFile=${knownHosts} -o StrictHostKeyChecking=yes -o HostKeyAlgorithms=ssh-ed25519 -o BatchMode=yes`,
    }
  }

  /** Commit atual da branch no remoto (git ls-remote), sem baixar nada. */
  async remoteHead(app: string, url: string, branch: string): Promise<string> {
    const kind = classifyGitUrl(url, this.allowFileUrls)
    if (!/^[\w./-]+$/.test(branch) || branch.startsWith('-')) throw new ApiFailure('invalid_input', 'branch inválida')
    const env = { GIT_TERMINAL_PROMPT: '0', ...(kind === 'ssh' ? await this.sshEnv(app) : {}) }
    const r = await run('git', [...GIT_SAFE, 'ls-remote', '--', url, `refs/heads/${branch}`], { env: { ...GIT_SAFE_ENV, ...env }, timeoutMs: 60_000 })
    if (r.code !== 0) throw new Error(`git ls-remote falhou: ${(r.stderr || r.stdout).trim().split('\n').at(-1)}`)
    const hash = r.stdout.split(/\s/)[0] ?? ''
    if (!/^[0-9a-f]{40}$/.test(hash)) throw new Error(`a branch ${branch} não existe no repositório`)
    return hash
  }

  /** Clona (ou atualiza) a branch em `dest`, sem histórico. Devolve o commit. */
  async fetch(app: string, url: string, branch: string, dest: string, log: (l: string) => void): Promise<string> {
    const kind = classifyGitUrl(url, this.allowFileUrls)
    if (!/^[\w./-]+$/.test(branch) || branch.startsWith('-')) throw new ApiFailure('invalid_input', 'branch inválida')
    const env = { GIT_TERMINAL_PROMPT: '0', ...(kind === 'ssh' ? await this.sshEnv(app) : {}) }
    const git = async (args: string[], cwd?: string) => {
      const r = await run('git', [...GIT_SAFE, ...args], { cwd, env: { ...GIT_SAFE_ENV, ...env }, timeoutMs: 10 * 60 * 1000 })
      const out = (r.stderr + r.stdout).trim()
      if (out) log(out)
      if (r.code !== 0) throw new Error(`git ${args[0]} falhou: ${out.split('\n').at(-1)}`)
      return r.stdout.trim()
    }
    if (existsSync(join(dest, '.git'))) {
      log(`atualizando ${branch}…`)
      await git(['fetch', '--depth', '1', 'origin', branch], dest)
      await git(['reset', '--hard', 'FETCH_HEAD'], dest)
      await git(['clean', '-fdx'], dest)
    } else {
      log(`clonando ${url} (${branch})…`)
      await rm(dest, { recursive: true, force: true })
      await git(['clone', '--depth', '1', '--branch', branch, '--', url, dest])
    }
    return git(['rev-parse', 'HEAD'], dest)
  }

  /** Extrai um tar.gz enviado, recusando caminhos absolutos, "..", links e dispositivos. */
  async extractUpload(archive: string, dest: string) {
    const list = await run('tar', ['-tvzf', archive])
    if (list.code !== 0) throw new ApiFailure('invalid_input', 'o arquivo enviado não é um tar.gz válido')
    const names = await run('tar', ['-tzf', archive])
    let total = 0
    for (const line of list.stdout.split('\n').filter(Boolean)) {
      // Link simbólico, hard link (o busybox mostra como arquivo comum com " -> " ou "link to") e especiais: fora.
      if (!'-d'.includes(line[0]!) || / -> | link to /.test(line)) {
        throw new ApiFailure('invalid_input', 'o pacote tem links ou arquivos especiais; envie só arquivos e pastas')
      }
      total += Number(line.trim().split(/\s+/)[2]) || 0
    }
    // Bomba de compressão: 500 MB comprimidos podem virar terabytes.
    if (total > MAX_EXTRACTED_BYTES) throw new ApiFailure('invalid_input', `o pacote extraído passa de ${MAX_EXTRACTED_BYTES / 1e9} GB`)
    for (const name of names.stdout.split('\n').filter(Boolean)) {
      if (name.startsWith('/') || name.split('/').includes('..')) {
        throw new ApiFailure('invalid_input', `caminho proibido no pacote: ${name}`)
      }
    }
    await rm(dest, { recursive: true, force: true })
    await mkdir(dest, { recursive: true })
    // O core roda sem root: os arquivos extraídos ficam com o dono do processo, nunca o do pacote.
    const r = await run('tar', ['-xzf', archive, '-C', dest])
    if (r.code !== 0) throw new Error(`falha ao extrair: ${r.stderr.trim()}`)
  }
}
