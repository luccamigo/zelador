import type { ContainerFsEntry } from '@capataz/shared'
import { posix } from 'node:path'
import { PassThrough, type Readable } from 'node:stream'
import type { HostAdapter } from '../docker/host.js'
import { ApiFailure } from '../errors.js'

/**
 * Lista um diretório de dentro do container com o `sh` e o `stat` dele (busybox ou coreutils).
 * O caminho vai como argumento ($1), nunca colado no script: não há como injetar comando.
 */
const LIST_SCRIPT = `cd -- "$1" 2>/dev/null || { echo "CAPATAZ:nodir" >&2; exit 3; }
for f in * .[!.]* ..?*; do
  [ -e "$f" ] || [ -L "$f" ] || continue
  stat -c '%F|%s|%Y|%A|%U|%n' -- "$f" 2>/dev/null || echo "?|0|0|?|?|$f"
done`

const MAX_ENTRIES = 5000
const MAX_READ = 1024 * 1024

export const normalizePath = (p: string) => {
  const n = posix.normalize(p)
  return n.length > 1 ? n.replace(/\/+$/, '') : '/'
}

export function parseListing(stdout: string): ContainerFsEntry[] {
  const entries: ContainerFsEntry[] = []
  for (const line of stdout.split('\n')) {
    const parts = line.split('|')
    if (parts.length < 6) continue
    const [kind, size, mtime, mode, owner] = parts
    const name = parts.slice(5).join('|')
    if (!name) continue
    const type: ContainerFsEntry['type'] = kind!.startsWith('directory')
      ? 'dir'
      : kind === 'symbolic link'
        ? 'link'
        : kind!.startsWith('regular')
          ? 'file'
          : 'other'
    entries.push({ name, type, size: Number(size) || 0, mtime: (Number(mtime) || 0) * 1000, mode: mode!, owner: owner! })
    if (entries.length >= MAX_ENTRIES) break
  }
  return entries.sort((a, b) => Number(b.type === 'dir') - Number(a.type === 'dir') || a.name.localeCompare(b.name))
}

/** Lê o primeiro arquivo de um tar (o que a API archive devolve para um caminho de arquivo). */
export function firstTarEntry(tar: Readable): Promise<{ name: string; size: number; type: 'file' | 'dir' | 'other'; body: Readable }> {
  return new Promise((resolve, reject) => {
    let header = Buffer.alloc(0)
    let done = false
    const body = new PassThrough()
    let remaining = 0
    let skipping = false
    const onData = (chunk: Buffer) => {
      if (!done) {
        header = Buffer.concat([header, chunk])
        if (header.length < 512) return
        const h = header.subarray(0, 512)
        const field = (a: number, b: number) => h.subarray(a, b).toString('utf8').replace(/\0.*$/s, '')
        const prefix = field(345, 500)
        const name = (prefix ? `${prefix}/` : '') + field(0, 100)
        const size = parseInt(field(124, 136).trim() || '0', 8)
        const flag = String.fromCharCode(h[156] ?? 48)
        // Cabeçalhos de nome longo (L / x) ficam de fora: para um arquivo, o tar do Docker manda o arquivo direto.
        const type = flag === '5' ? 'dir' : flag === '0' || flag === '\0' ? 'file' : 'other'
        done = true
        remaining = type === 'file' ? size : 0
        resolve({ name, size, type, body })
        chunk = header.subarray(512)
        if (remaining === 0) {
          body.end()
          skipping = true
          // Pasta ou especial: o resto do tar não interessa (o Docker mandaria o container inteiro).
          tar.destroy()
        }
      }
      if (skipping) return
      const take = chunk.subarray(0, remaining)
      remaining -= take.length
      if (take.length && !body.write(take)) {
        tar.pause()
        body.once('drain', () => tar.resume())
      }
      if (remaining === 0) {
        body.end()
        skipping = true
        tar.destroy()
      }
    }
    tar.on('data', onData)
    tar.on('error', (e) => (done ? body.destroy(e) : reject(e)))
    tar.on('end', () => {
      if (!done) reject(new ApiFailure('not_found', 'arquivo não encontrado no container'))
      else if (remaining > 0) body.destroy(new Error('arquivo truncado'))
    })
  })
}

export async function listContainerDir(host: HostAdapter, ref: string, path: string) {
  const p = normalizePath(path)
  const r = await host.execCapture(ref, ['sh', '-c', LIST_SCRIPT, 'capataz', p]).catch((err: Error) => {
    if (/not running|is not running|409/.test(err.message)) throw new ApiFailure('conflict', 'o container está parado; ligue para navegar (baixar um arquivo funciona parado)')
    throw err
  })
  if (r.code === 3 || r.stderr.includes('CAPATAZ:nodir')) throw new ApiFailure('not_found', `${p} não existe ou não é uma pasta`)
  if (r.code === 126 || r.code === 127 || /executable file not found|no such file or directory/i.test(r.stderr)) {
    throw new ApiFailure('conflict', 'esta imagem não tem shell (imagem mínima): não dá para listar pastas, mas dá para baixar um arquivo pelo caminho')
  }
  return { path: p, entries: parseListing(r.stdout) }
}

export async function readContainerFile(host: HostAdapter, ref: string, path: string) {
  const p = normalizePath(path)
  const entry = await firstTarEntry(await host.archive(ref, p).catch(notFound(p)))
  if (entry.type !== 'file') {
    entry.body.resume()
    throw new ApiFailure('invalid_input', `${p} não é um arquivo`)
  }
  const chunks: Buffer[] = []
  let got = 0
  try {
    for await (const c of entry.body as AsyncIterable<Buffer>) {
      if (got < MAX_READ) chunks.push(c.subarray(0, MAX_READ - got))
      got += c.length
      if (got >= MAX_READ) break
    }
  } finally {
    entry.body.destroy()
  }
  const buf = Buffer.concat(chunks)
  const binary = buf.subarray(0, 8000).includes(0)
  return { path: p, size: entry.size, binary, truncated: entry.size > MAX_READ, content: binary ? null : buf.toString('utf8') }
}

export const notFound = (p: string) => (err: Error) => {
  if (/404|no such file|not found/i.test(err.message)) throw new ApiFailure('not_found', `${p} não existe no container`)
  throw err
}
