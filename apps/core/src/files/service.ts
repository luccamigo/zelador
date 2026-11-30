import type { FileContent, FileEntry, FileListing, FileRoot, Permission, TrashItem } from '@capataz/shared'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, lstat, mkdir, open, readdir, realpath, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import type { FileRootConfig } from '../config.js'
import type { Db } from '../db.js'
import type { HostAdapter } from '../docker/host.js'
import { ApiFailure } from '../errors.js'
import type { StackService } from '../stacks/service.js'

export const TRASH_DIR = '.capataz-trash'
const TRASH_DAYS = 7
const MAX_TEXT = 1024 * 1024
const DB_FILE = /\.(db|sqlite3?|db-wal|db-shm|sqlite-wal|sqlite-shm|sqlite3-wal|sqlite3-shm)$|-wal$|-shm$/i
const STACK_COMPOSE = /^[^/]+\/(compose\.ya?ml|docker-compose\.ya?ml)$/
/** Nunca pelo explorador: config do git (roda comandos), atributos e submódulos. */
const GIT_NAMES = new Set(['.git', '.gitattributes', '.gitmodules'])
/** Na raiz de stacks, o que o Capataz usa para decidir o que é seguro: só pelo editor do stack. */
const STACK_PROTECTED = /^(compose\.ya?ml|docker-compose\.ya?ml|capataz\.json|capataz\.lock\.json|\.env)$/

const isInside = (base: string, p: string) => {
  const rel = relative(base, p)
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith('/'))
}

export function validName(name: string) {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0') || name.length > 255) {
    throw new ApiFailure('invalid_input', `nome inválido: "${name}"`)
  }
  return name
}

const etagOf = (s: { mtimeMs: number; size: number }) => `${Math.floor(s.mtimeMs)}-${s.size}`

type TrashRow = {
  id: number
  root: string
  original_path: string
  trash_path: string
  size_bytes: number
  deleted_by: string
  deleted_at: number
  expires_at: number
}

async function sizeOf(path: string): Promise<number> {
  const s = await lstat(path)
  if (!s.isDirectory()) return s.size
  let total = 0
  for (const e of await readdir(path)) total += await sizeOf(join(path, e)).catch(() => 0)
  return total
}

/**
 * Explorador de arquivos restrito a raízes declaradas. Todo caminho é resolvido com realpath e precisa
 * continuar dentro da raiz; links para fora aparecem mas não são seguidos.
 */
export class FileService {
  constructor(
    private readonly db: Db,
    private readonly cfg: FileRootConfig[],
    private readonly host: HostAdapter,
    private readonly stacks: StackService | null,
    /** Pastas que o explorador nunca abre, mesmo dentro de uma raiz (ex.: cópias de dados dos apps). */
    private readonly deny: string[] = [],
  ) {}

  /** .git em qualquer nível e as pastas negadas ficam fora, para ler e para escrever. */
  private async guardPath(base: string, abs: string) {
    if (relative(base, abs).split('/').some((seg) => GIT_NAMES.has(seg))) {
      throw new ApiFailure('forbidden', 'arquivos do git não abrem pelo explorador')
    }
    for (const d of this.deny) {
      const real = await realpath(d).catch(() => resolve(d))
      if (isInside(real, abs)) throw new ApiFailure('forbidden', 'esta pasta é do Capataz e não abre pelo explorador')
    }
  }

  /** Na raiz de stacks: compose, capataz.json, lock e .env de cada stack, e a própria pasta do stack, só pelo editor. */
  private async guardProtected(root: FileRootConfig, abs: string) {
    if (!this.stacks) return
    const base = await realpath(root.path)
    if (base !== (await realpath(this.stacks.root).catch(() => resolve(this.stacks!.root)))) return
    const parts = relative(base, abs).split('/')
    if (parts.length === 1 && (parts[0] === '.gitignore' || existsSync(join(abs, 'capataz.json')))) {
      throw new ApiFailure('forbidden', 'a pasta de um stack não se move nem se apaga pelo explorador')
    }
    if (parts.length === 2 && STACK_PROTECTED.test(parts[1]!)) {
      throw new ApiFailure('forbidden', `${parts[1]} só muda pelo editor do stack (ou pelas variáveis do app), que confere o que é perigoso`)
    }
  }

  private canWrite(root: FileRootConfig, perms: Permission[]) {
    if (root.mode === 'ro') return false
    if (root.mode === 'admin') return perms.includes('system.write')
    return perms.includes('files.write')
  }

  roots(perms: Permission[]): FileRoot[] {
    return this.cfg
      .filter((r) => existsSync(r.path))
      .map((r) => ({ id: r.id, label: r.label, path: r.path, mode: r.mode, writable: this.canWrite(r, perms) }))
  }

  private root(id: string): FileRootConfig {
    const r = this.cfg.find((x) => x.id === id)
    if (!r) throw new ApiFailure('not_found', `raiz "${id}" não existe`)
    return r
  }

  private writable(rootId: string, perms: Permission[]) {
    const r = this.root(rootId)
    if (!this.canWrite(r, perms)) {
      throw new ApiFailure('forbidden', r.mode === 'admin' ? `só Admin escreve em ${r.label}` : `${r.label} é somente leitura`)
    }
    return r
  }

  /** Caminho real de algo que existe, garantido dentro da raiz. */
  async resolveExisting(rootId: string, rel: string): Promise<{ root: FileRootConfig; abs: string; rel: string }> {
    const root = this.root(rootId)
    const base = await realpath(root.path)
    const wanted = resolve(base, `./${rel}`)
    if (!isInside(base, wanted)) throw new ApiFailure('forbidden', 'caminho fora da raiz')
    const abs = await realpath(wanted).catch(() => {
      throw new ApiFailure('not_found', `não encontrado: ${rel || '/'}`)
    })
    if (!isInside(base, abs)) throw new ApiFailure('forbidden', 'este link aponta para fora da raiz')
    await this.guardPath(base, abs)
    return { root, abs, rel: relative(base, abs) }
  }

  /** Destino de algo novo: a pasta-mãe precisa existir dentro da raiz e o nome ser válido. */
  private async resolveNew(rootId: string, rel: string) {
    const name = validName(basename(rel))
    const parent = await this.resolveExisting(rootId, dirname(rel) === '.' ? '' : dirname(rel))
    if (parent.rel.split('/')[0] === TRASH_DIR) throw new ApiFailure('forbidden', 'use a lixeira pelas ações próprias')
    const abs = join(parent.abs, name)
    const base = await realpath(parent.root.path)
    await this.guardPath(base, abs)
    return { root: parent.root, abs, rel: relative(base, abs), parent: parent.abs }
  }

  // --- leitura ------------------------------------------------------------------------

  async list(rootId: string, rel: string): Promise<FileListing> {
    const { root, abs, rel: real } = await this.resolveExisting(rootId, rel)
    const base = await realpath(root.path)
    if (!(await stat(abs)).isDirectory()) throw new ApiFailure('invalid_input', 'isto é um arquivo, não uma pasta')
    const entries: FileEntry[] = []
    for (const d of await readdir(abs, { withFileTypes: true })) {
      if (real === '' && d.name === TRASH_DIR) continue
      const p = join(abs, d.name)
      const s = await lstat(p).catch(() => null)
      if (!s) continue
      let type: FileEntry['type'] = s.isDirectory() ? 'dir' : s.isFile() ? 'file' : s.isSymbolicLink() ? 'symlink' : 'other'
      let outside = false
      if (type === 'symlink') {
        const target = await realpath(p).catch(() => null)
        outside = !target || !isInside(base, target)
        if (!outside && target) {
          const ts = await stat(target)
          type = ts.isDirectory() ? 'dir' : 'file'
        }
      }
      entries.push({
        name: d.name,
        type,
        size: s.size,
        mtime: s.mtimeMs,
        mode: (s.mode & 0o7777).toString(8).padStart(4, '0'),
        uid: s.uid,
        gid: s.gid,
        outside,
      })
    }
    entries.sort((a, b) => (a.type === 'dir') !== (b.type === 'dir') ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name))
    return { root: rootId, path: real, entries, usedBy: await this.usedBy(abs) }
  }

  /** Containers que montam esta pasta, uma acima ou uma abaixo dela. */
  async usedBy(abs: string) {
    const mounts = await this.host.mounts().catch(() => [])
    // Origem das montagens também em forma real: um link no caminho (ex.: /var → /private/var) não pode esconder o uso.
    const real = await Promise.all(mounts.map(async (m) => ({ ...m, source: await realpath(m.source).catch(() => m.source) })))
    const seen = new Set<string>()
    return real
      .filter((m) => isInside(m.source, abs) || isInside(abs, m.source))
      .filter((m) => !seen.has(m.container) && seen.add(m.container))
      .map((m) => ({ container: m.container, running: m.running, destination: m.destination }))
  }

  async read(rootId: string, rel: string): Promise<FileContent> {
    const { abs, rel: real } = await this.resolveExisting(rootId, rel)
    const s = await stat(abs)
    if (!s.isFile()) throw new ApiFailure('invalid_input', 'só arquivos podem ser abertos')
    const fh = await open(abs, 'r')
    try {
      const len = Math.min(s.size, MAX_TEXT)
      const buf = Buffer.alloc(len)
      await fh.read(buf, 0, len, 0)
      const binary = buf.subarray(0, 8192).includes(0)
      return {
        path: real,
        size: s.size,
        mtime: s.mtimeMs,
        etag: etagOf(s),
        binary,
        truncated: s.size > MAX_TEXT,
        content: binary || s.size > MAX_TEXT ? '' : buf.toString('utf8'),
      }
    } finally {
      await fh.close()
    }
  }

  // --- escrita ------------------------------------------------------------------------

  /** Arquivo de banco montado por container rodando: escrever por fora corrompe. */
  private async guardDatabase(abs: string) {
    if (!DB_FILE.test(abs)) return
    const live = (await this.usedBy(dirname(abs))).find((m) => m.running)
    if (live) throw new ApiFailure('forbidden', `arquivo de banco em uso por ${live.container}; pare o app antes de mexer nele`)
  }

  private async commitIfCompose(root: FileRootConfig, absPaths: string[], author: string, message: string) {
    if (!this.stacks || resolve(root.path) !== resolve(this.stacks.root)) return
    const base = await realpath(root.path)
    // O git trabalha com o caminho configurado da raiz; os caminhos aqui são reais (realpath).
    const composes = absPaths.map((p) => relative(base, p)).filter((rel) => STACK_COMPOSE.test(rel))
    if (composes.length) await this.stacks.commit(author, message, composes.map((rel) => join(this.stacks!.root, rel)))
  }

  async write(rootId: string, rel: string, content: string, etag: string | undefined, perms: Permission[], author: string) {
    const root = this.writable(rootId, perms)
    const target = existsSync(resolve(root.path, `./${rel}`))
      ? await this.resolveExisting(rootId, rel)
      : await this.resolveNew(rootId, rel)
    await this.guardProtected(root, target.abs)
    await this.guardDatabase(target.abs)
    if (existsSync(target.abs)) {
      const s = await stat(target.abs)
      if (!s.isFile()) throw new ApiFailure('invalid_input', 'só arquivos podem ser salvos')
      if (etag && etag !== etagOf(s)) throw new ApiFailure('conflict', 'o arquivo mudou desde que você abriu')
    }
    const tmp = `${target.abs}.capataz-${randomBytes(4).toString('hex')}`
    await writeFile(tmp, content)
    await rename(tmp, target.abs)
    await this.commitIfCompose(root, [target.abs], author, `Edita ${target.rel} pelo explorador`)
    return { etag: etagOf(await stat(target.abs)) }
  }

  async mkdir(rootId: string, rel: string, perms: Permission[]) {
    const wroot = this.writable(rootId, perms)
    const t = await this.resolveNew(rootId, rel)
    await this.guardProtected(wroot, t.abs)
    if (existsSync(t.abs)) throw new ApiFailure('conflict', `já existe: ${t.rel}`)
    await mkdir(t.abs)
  }

  async move(rootId: string, from: string, to: string, perms: Permission[], author: string, copy = false) {
    const root = this.writable(rootId, perms)
    const src = await this.resolveExisting(rootId, from)
    if (!copy) await this.guardProtected(root, src.abs)
    if (src.rel === '') throw new ApiFailure('invalid_input', 'não dá para mover a raiz')
    await this.guardDatabase(src.abs)
    const dst = await this.resolveNew(rootId, to)
    await this.guardProtected(root, dst.abs)
    if (existsSync(dst.abs)) throw new ApiFailure('conflict', `já existe: ${dst.rel}`)
    if (isInside(src.abs, dst.abs)) throw new ApiFailure('invalid_input', 'não dá para pôr uma pasta dentro dela mesma')
    if (copy) await cp(src.abs, dst.abs, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true })
    else await rename(src.abs, dst.abs)
    await this.commitIfCompose(root, copy ? [dst.abs] : [src.abs, dst.abs], author, `${copy ? 'Copia' : 'Move'} ${src.rel} → ${dst.rel}`)
  }

  // --- lixeira ------------------------------------------------------------------------

  async trash(rootId: string, paths: string[], perms: Permission[], author: string, now = Date.now()) {
    const root = this.writable(rootId, perms)
    const base = await realpath(root.path)
    const batch = join(base, TRASH_DIR, `${now}-${randomBytes(3).toString('hex')}`)
    const moved: string[] = []
    for (const p of paths) {
      const src = await this.resolveExisting(rootId, p)
      await this.guardProtected(root, src.abs)
      if (src.rel === '' || src.rel.split('/')[0] === TRASH_DIR) throw new ApiFailure('invalid_input', `não dá para apagar ${p || 'a raiz'}`)
      await this.guardDatabase(src.abs)
      const dest = join(batch, src.rel)
      await mkdir(dirname(dest), { recursive: true })
      const size = await sizeOf(src.abs)
      await rename(src.abs, dest)
      this.db
        .prepare(
          'insert into trash_items (root, original_path, trash_path, size_bytes, deleted_by, deleted_at, expires_at) values (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(rootId, src.rel, dest, size, author, now, now + TRASH_DAYS * 86_400_000)
      moved.push(src.abs)
    }
    await this.commitIfCompose(root, moved, author, `Manda ${moved.length} item(ns) para a lixeira`)
    return { moved: moved.length }
  }

  trashList(rootId: string): TrashItem[] {
    this.root(rootId)
    return (this.db.prepare('select * from trash_items where root = ? order by deleted_at desc').all(rootId) as TrashRow[]).map(
      (r) => ({
        id: r.id,
        root: r.root,
        originalPath: r.original_path,
        sizeBytes: r.size_bytes,
        deletedBy: r.deleted_by,
        deletedAt: r.deleted_at,
        expiresAt: r.expires_at,
      }),
    )
  }

  async restore(id: number, perms: Permission[], author: string) {
    const row = this.db.prepare('select * from trash_items where id = ?').get(id) as TrashRow | undefined
    if (!row) throw new ApiFailure('not_found', 'item não está na lixeira')
    const root = this.writable(row.root, perms)
    const dest = await this.resolveNew(row.root, row.original_path).catch(async (err) => {
      // A pasta original sumiu: recria o caminho antes de devolver.
      if (!(err instanceof ApiFailure) || err.code !== 'not_found') throw err
      await mkdir(join(await realpath(root.path), dirname(row.original_path)), { recursive: true })
      return this.resolveNew(row.root, row.original_path)
    })
    await this.guardProtected(root, dest.abs)
    if (existsSync(dest.abs)) throw new ApiFailure('conflict', `já existe algo em ${row.original_path}; renomeie antes de restaurar`)
    await rename(row.trash_path, dest.abs)
    this.db.prepare('delete from trash_items where id = ?').run(id)
    await this.commitIfCompose(root, [dest.abs], author, `Restaura ${row.original_path} da lixeira`)
  }

  /** Esvazia a lixeira da raiz (ou só o que expirou, na limpeza automática). */
  async emptyTrash(rootId: string, onlyExpired = false, now = Date.now()) {
    const rows = this.db
      .prepare(`select * from trash_items where root = ?${onlyExpired ? ' and expires_at <= ?' : ''}`)
      .all(...(onlyExpired ? [rootId, now] : [rootId])) as TrashRow[]
    let freed = 0
    for (const r of rows) {
      await rm(r.trash_path, { recursive: true, force: true })
      this.db.prepare('delete from trash_items where id = ?').run(r.id)
      freed += r.size_bytes
    }
    return { removed: rows.length, freedBytes: freed }
  }

  async purgeExpired() {
    for (const r of this.cfg) await this.emptyTrash(r.id, true).catch(() => {})
  }

  // --- arquivos brutos (download / upload / preview) -----------------------------------

  async openForRead(rootId: string, rel: string) {
    const t = await this.resolveExisting(rootId, rel)
    return { ...t, stat: await stat(t.abs) }
  }

  async prepareUpload(rootId: string, dir: string, name: string, size: number, perms: Permission[]) {
    const uroot = this.writable(rootId, perms)
    const t = await this.resolveNew(rootId, dir ? `${dir}/${validName(name)}` : validName(name))
    await this.guardProtected(uroot, t.abs)
    if (existsSync(t.abs)) throw new ApiFailure('conflict', `já existe um arquivo "${name}" aqui`)
    const fs = await statfs(t.parent)
    if (size > 0 && fs.bavail * fs.bsize < size + 100 * 1024 * 1024) {
      throw new ApiFailure('conflict', 'espaço livre insuficiente nesse disco')
    }
    return t
  }

  /** Descrição da lixeira para a confirmação de esvaziar. */
  trashSummary(rootId: string) {
    const items = this.trashList(rootId)
    return { count: items.length, bytes: items.reduce((s, i) => s + i.sizeBytes, 0), label: this.root(rootId).label }
  }

  rootLabel(rootId: string) {
    return this.root(rootId).label
  }
}

