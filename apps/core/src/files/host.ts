import type { FileContent, FileEntry, FileListing } from '@capataz/shared'
import { posix } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { firstTarEntry } from '../containers/fs.js'
import type { HostAdapter } from '../docker/host.js'
import { ApiFailure } from '../errors.js'
import { TASK_IMAGE } from '../snapshots/service.js'

/** Id da raiz virtual "Servidor (/)" no explorador. */
export const HOST_ROOT_ID = 'servidor'
const MAX_TEXT = 1024 * 1024

/** Nunca se escreve aqui: são do kernel ou do runtime (escrever não persiste ou derruba o sistema). */
const NO_WRITE = /^\/(proc|sys|dev|run)(\/|$)/
/** Mudanças aqui mexem no sistema, no Docker ou no acesso ao servidor: pedem confirmação digitada de Admin. */
const CRITICAL = /^\/(etc|boot|usr|bin|sbin|lib|lib32|lib64|root|var\/lib\/docker|var\/spool\/cron)(\/|$)|\/\.ssh(\/|$)|^\/$/

/** "a/b" (relativo à raiz do explorador) → "/a/b" normalizado, sem sair de "/". */
export function hostPath(rel: string): string {
  if (rel.includes('\0')) throw new ApiFailure('invalid_input', 'caminho inválido')
  const p = posix.normalize(`/${rel}`)
  return p.length > 1 ? p.replace(/\/+$/, '') : '/'
}

export const isCritical = (p: string) => CRITICAL.test(p)

const q = (s: string) => s // os caminhos vão como argumento ($1, $2), nunca colados no script

/**
 * O disco inteiro do servidor, só para Admin, pelo auxiliar (busybox, sem rede): o core continua sem root.
 * Leitura com "/" montado só leitura; escrita monta só a pasta que muda.
 */
export class HostFs {
  constructor(private readonly host: HostAdapter) {}

  private async run(cmd: string[], binds: string[], label = 'servidor') {
    const r = await this.host.runTask({ image: TASK_IMAGE, cmd: ['sh', '-c', cmd[0]!, label, ...cmd.slice(1)], binds, timeoutMs: 60_000 })
    return r
  }

  async list(rel: string): Promise<FileListing> {
    const p = hostPath(rel)
    const r = await this.run(
      [
        `cd -- "$1" 2>/dev/null || { echo CAPATAZ:nodir; exit 3; }
for f in * .[!.]* ..?*; do
  [ -e "$f" ] || [ -L "$f" ] || continue
  stat -c '%F|%s|%Y|%a|%u|%g|%n' -- "$f" 2>/dev/null
done`,
        `/host${q(p)}`,
      ],
      ['/:/host:ro'],
    )
    if (r.code === 3 || r.output.includes('CAPATAZ:nodir')) throw new ApiFailure('not_found', `${p} não existe ou não é uma pasta`)
    const entries: FileEntry[] = []
    for (const line of r.output.split('\n')) {
      const parts = line.split('|')
      if (parts.length < 7) continue
      const [kind, size, mtime, mode, uid, gid] = parts
      const name = parts.slice(6).join('|')
      if (!name) continue
      const type: FileEntry['type'] = kind!.startsWith('directory') ? 'dir' : kind === 'symbolic link' ? 'symlink' : kind!.startsWith('regular') ? 'file' : 'other'
      entries.push({
        name,
        type,
        size: Number(size) || 0,
        mtime: (Number(mtime) || 0) * 1000,
        mode: (Number.parseInt(mode!, 8) & 0o7777).toString(8).padStart(4, '0'),
        uid: Number(uid) || 0,
        gid: Number(gid) || 0,
        // Links do servidor apontam para caminhos do servidor: aparecem, mas não são seguidos aqui.
        outside: type === 'symlink',
      })
      if (entries.length >= 5000) break
    }
    entries.sort((a, b) => Number(b.type === 'dir') - Number(a.type === 'dir') || a.name.localeCompare(b.name))
    return { root: HOST_ROOT_ID, path: p === '/' ? '' : p.slice(1), entries, usedBy: [] }
  }

  private async stat(p: string): Promise<{ type: string; size: number; mtime: number; mode: number; uid: number; gid: number } | null> {
    const r = await this.run([`stat -c '%F|%s|%Y|%a|%u|%g' -- "$1" 2>/dev/null || echo CAPATAZ:none`, `/host${p}`], ['/:/host:ro'])
    const line = r.output.split('\n').find((l) => l.includes('|'))
    if (!line || r.output.includes('CAPATAZ:none')) return null
    const [type, size, mtime, mode, uid, gid] = line.split('|')
    return { type: type!, size: Number(size), mtime: Number(mtime) * 1000, mode: Number.parseInt(mode!, 8), uid: Number(uid), gid: Number(gid) }
  }

  async read(rel: string): Promise<FileContent> {
    const p = hostPath(rel)
    const s = await this.stat(p)
    if (!s) throw new ApiFailure('not_found', `${p} não existe`)
    if (!s.type.startsWith('regular')) throw new ApiFailure('invalid_input', `${p} não é um arquivo`)
    const etag = `${Math.floor(s.mtime)}-${s.size}`
    const { stream, done } = await this.host.taskArchive({ image: TASK_IMAGE, binds: ['/:/host:ro'] }, `/host${p}`)
    try {
      const entry = await firstTarEntry(stream)
      const chunks: Buffer[] = []
      let got = 0
      for await (const c of entry.body as AsyncIterable<Buffer>) {
        if (got < MAX_TEXT + 1) chunks.push(c.subarray(0, MAX_TEXT + 1 - got))
        got += c.length
        if (got > MAX_TEXT) break
      }
      entry.body.destroy()
      const buf = Buffer.concat(chunks)
      const binary = buf.subarray(0, 8000).includes(0)
      const truncated = s.size > MAX_TEXT
      return { path: p.slice(1), size: s.size, mtime: s.mtime, etag, binary, content: binary || truncated ? '' : buf.toString('utf8'), truncated }
    } finally {
      stream.destroy()
      await done()
    }
  }

  /** Stream de um arquivo (ou tar de uma pasta) do servidor, para baixar. */
  async open(rel: string): Promise<{ name: string; dir: boolean; size: number; stream: Readable; done: () => Promise<void> }> {
    const p = hostPath(rel)
    const s = await this.stat(p)
    if (!s) throw new ApiFailure('not_found', `${p} não existe`)
    const dir = s.type.startsWith('directory')
    if (!dir && !s.type.startsWith('regular')) throw new ApiFailure('invalid_input', 'só arquivos e pastas podem ser baixados')
    const { stream, done } = await this.host.taskArchive({ image: TASK_IMAGE, binds: ['/:/host:ro'] }, `/host${p}`)
    if (dir) return { name: posix.basename(p) || 'raiz', dir, size: 0, stream, done }
    const entry = await firstTarEntry(stream)
    entry.body.on('close', () => void done())
    return { name: posix.basename(p), dir, size: entry.size, stream: entry.body, done }
  }

  private guardWrite(p: string) {
    if (p === '/') throw new ApiFailure('forbidden', 'a raiz do servidor não se altera inteira')
    if (NO_WRITE.test(p)) throw new ApiFailure('forbidden', `${p.split('/')[1]} é do kernel ou do sistema em execução: não se escreve aí`)
  }

  /** Grava (cria ou substitui) um arquivo, mantendo dono e permissões do que já existia. */
  async writeStream(rel: string, body: Readable, size: number, etag?: string, mustNotExist = false) {
    const p = hostPath(rel)
    this.guardWrite(p)
    const parent = posix.dirname(p)
    const ps = await this.stat(parent)
    if (!ps?.type.startsWith('directory')) throw new ApiFailure('not_found', `a pasta ${parent} não existe`)
    const cur = await this.stat(p)
    if (cur && mustNotExist) throw new ApiFailure('conflict', `${p} já existe`)
    if (cur && !cur.type.startsWith('regular')) throw new ApiFailure('invalid_input', `${p} não é um arquivo`)
    if (cur && etag && etag !== `${Math.floor(cur.mtime)}-${cur.size}`) throw new ApiFailure('conflict', 'o arquivo mudou desde que você abriu')
    const tar = tarOfOne(posix.basename(p), size, body, { mode: cur ? cur.mode & 0o7777 : 0o644, uid: cur?.uid ?? 0, gid: cur?.gid ?? 0 })
    await this.host.taskPut({ image: TASK_IMAGE, binds: [`${parent}:/w`] }, '/w', tar)
    const after = await this.stat(p)
    return { etag: after ? `${Math.floor(after.mtime)}-${after.size}` : '' }
  }

  write(rel: string, content: string, etag?: string) {
    const buf = Buffer.from(content, 'utf8')
    return this.writeStream(rel, Readable.from([buf]), buf.length, etag)
  }

  async mkdir(rel: string) {
    const p = hostPath(rel)
    this.guardWrite(p)
    const parent = posix.dirname(p)
    const r = await this.run([`mkdir -- "/w/$1"`, posix.basename(p)], [`${parent}:/w`])
    if (r.code !== 0) throw new ApiFailure('conflict', `não deu para criar ${p}: ${r.output.trim().slice(-200)}`)
  }

  async move(from: string, to: string, copy: boolean) {
    const a = hostPath(from)
    const b = hostPath(to)
    this.guardWrite(b)
    if (!copy) this.guardWrite(a)
    if (b === a || b.startsWith(`${a}/`)) throw new ApiFailure('invalid_input', 'não dá para pôr uma pasta dentro dela mesma')
    if (await this.stat(b)) throw new ApiFailure('conflict', `${b} já existe`)
    const r = await this.run(
      [copy ? `cp -a -- "/a/$1" "/b/$2"` : `mv -- "/a/$1" "/b/$2"`, posix.basename(a), posix.basename(b)],
      [`${posix.dirname(a)}:/a`, `${posix.dirname(b)}:/b`],
    )
    if (r.code !== 0) throw new ApiFailure('conflict', `${copy ? 'cópia' : 'movimento'} falhou: ${r.output.trim().slice(-200)}`)
  }

  /** Apaga de vez (no servidor não há lixeira). A confirmação digitada vem antes, na operação. */
  async remove(rels: string[]) {
    for (const rel of rels) {
      const p = hostPath(rel)
      this.guardWrite(p)
      const r = await this.run([`rm -rf -- "/w/$1"`, posix.basename(p)], [`${posix.dirname(p)}:/w`])
      if (r.code !== 0) throw new ApiFailure('conflict', `não deu para apagar ${p}: ${r.output.trim().slice(-200)}`)
    }
    return { moved: rels.length }
  }
}

/** Tar (ustar) com um arquivo só, em stream: cabeçalho + conteúdo + preenchimento + fim. */
export function tarOfOne(name: string, size: number, body: Readable, meta: { mode: number; uid: number; gid: number }): Readable {
  if (Buffer.byteLength(name) > 100) throw new ApiFailure('invalid_input', 'nome de arquivo longo demais')
  const h = Buffer.alloc(512)
  const put = (s: string, off: number, len: number) => h.write(s, off, len, 'utf8')
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, '0') + '\0'
  put(name, 0, 100)
  put(oct(meta.mode, 8), 100, 8)
  put(oct(meta.uid, 8), 108, 8)
  put(oct(meta.gid, 8), 116, 8)
  put(oct(size, 12), 124, 12)
  put(oct(Math.floor(Date.now() / 1000), 12), 136, 12)
  h.fill(' ', 148, 156)
  put('0', 156, 1)
  put('ustar\0', 257, 6)
  put('00', 263, 2)
  let sum = 0
  for (const b of h) sum += b
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8)
  const out = new PassThrough()
  out.write(h)
  let sent = 0
  body.on('data', (c: Buffer) => {
    sent += c.length
    if (sent > size) return out.destroy(new Error('o arquivo é maior que o tamanho declarado'))
    if (!out.write(c)) {
      body.pause()
      out.once('drain', () => body.resume())
    }
  })
  body.on('error', (e) => out.destroy(e))
  body.on('end', () => {
    if (sent !== size) return out.destroy(new Error('o envio terminou antes do tamanho declarado'))
    out.end(Buffer.alloc(((512 - (size % 512)) % 512) + 1024))
  })
  return out
}
