// Utilitários do explorador de arquivos: caminhos relativos à raiz, URLs e tipo pelo nome.
import { LOCAL_HOST_ID } from '@capataz/shared'
import { uploadRaw, type UploadHandle, type UploadProgress } from './upload'

/** Junta pasta + nome num caminho relativo ("" = raiz). */
export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name
}

export function parentPath(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

export function baseName(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? path : path.slice(i + 1)
}

/** `a/b/c` → ['a', 'a/b', 'a/b/c'] */
export function ancestors(path: string): string[] {
  if (!path) return []
  const parts = path.split('/')
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
}

/** `dest` é a própria pasta `src` ou fica dentro dela. */
export function isInside(dest: string, src: string): boolean {
  return dest === src || dest.startsWith(`${src}/`)
}

const q = (root: string, path: string) => `root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`

/**
 * Rotas HTTP diretas (stream, Range, upload) do servidor escolhido: /api/files/... neste servidor,
 * /api/hosts/:hostId/files/... nos outros (o painel repassa o stream para o nó).
 */
export function hostStreamBase(hostId: string): string {
  return hostId === LOCAL_HOST_ID ? '/api' : `/api/hosts/${encodeURIComponent(hostId)}`
}

export const rawUrl = (hostId: string, root: string, path: string) =>
  `${hostStreamBase(hostId)}/files/raw?${q(root, path)}`
export const downloadUrl = (hostId: string, root: string, path: string) =>
  `${hostStreamBase(hostId)}/files/download?${q(root, path)}`

export function uploadFile(
  hostId: string,
  root: string,
  dir: string,
  name: string,
  file: Blob,
  onProgress?: (p: UploadProgress) => void,
): UploadHandle<{ path: string }> {
  const url = `${hostStreamBase(hostId)}/files/upload?root=${encodeURIComponent(root)}&dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(name)}`
  return uploadRaw<{ path: string }>(url, file, onProgress)
}

/** Baixar de dentro de um container: arquivo vem cru, pasta vem como .tar. Funciona com ele parado. */
export const containerDownloadUrl = (hostId: string, ref: string, path: string) =>
  `${hostStreamBase(hostId)}/containers/${encodeURIComponent(ref)}/fs/download?path=${encodeURIComponent(path)}`

/** Dispara o download pelo navegador de uma URL que responde com attachment. */
export function downloadHref(href: string): void {
  const a = document.createElement('a')
  a.href = href
  a.download = ''
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}

/** Baixa um arquivo ou pasta do explorador (pasta vem como .tar.gz). */
export function triggerDownload(hostId: string, root: string, path: string): void {
  downloadHref(downloadUrl(hostId, root, path))
}

export function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i <= 0 ? '' : name.slice(i + 1).toLowerCase()
}

export type PreviewKind = 'image' | 'pdf' | 'audio' | 'video' | 'text'

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico'])
const AUDIO = new Set(['mp3', 'ogg', 'oga', 'wav', 'flac', 'm4a', 'aac', 'opus'])
const VIDEO = new Set(['mp4', 'webm', 'mkv', 'mov', 'm4v', 'ogv'])

/** SVG e HTML nunca são renderizados: caem em "text" e aparecem como código-fonte. */
export function previewKind(name: string): PreviewKind {
  const ext = extOf(name)
  if (IMAGE.has(ext)) return 'image'
  if (ext === 'pdf') return 'pdf'
  if (AUDIO.has(ext)) return 'audio'
  if (VIDEO.has(ext)) return 'video'
  return 'text'
}

export type LangId =
  | 'yaml'
  | 'json'
  | 'javascript'
  | 'typescript'
  | 'markdown'
  | 'shell'
  | 'ini'
  | 'toml'
  | 'xml'
  | 'dockerfile'
  | 'plain'

const LANG_BY_EXT: Record<string, LangId> = {
  yml: 'yaml',
  yaml: 'yaml',
  json: 'json',
  jsonc: 'json',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  md: 'markdown',
  markdown: 'markdown',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  env: 'shell',
  ini: 'ini',
  conf: 'ini',
  cfg: 'ini',
  properties: 'ini',
  toml: 'toml',
  xml: 'xml',
  svg: 'xml',
  html: 'xml',
  htm: 'xml',
  plist: 'xml',
}

export function langFor(name: string): LangId {
  const lower = name.toLowerCase()
  if (lower === 'dockerfile' || lower.endsWith('.dockerfile')) return 'dockerfile'
  if (lower === '.env' || lower.startsWith('.env.')) return 'shell'
  return LANG_BY_EXT[extOf(name)] ?? 'plain'
}

/** "foto.jpg" → "foto (1).jpg" */
export function suggestFreeName(name: string, taken: Set<string>): string {
  const i = name.lastIndexOf('.')
  const stem = i > 0 ? name.slice(0, i) : name
  const ext = i > 0 ? name.slice(i) : ''
  for (let n = 1; n < 1000; n++) {
    const candidate = `${stem} (${n})${ext}`
    if (!taken.has(candidate)) return candidate
  }
  return `${stem}-${Date.now()}${ext}`
}

/** Nome de arquivo/pasta aceitável (sem barra, sem . ou ..). */
export function validEntryName(name: string): string | null {
  const n = name.trim()
  if (!n) return 'Informe um nome.'
  if (n === '.' || n === '..') return 'Nome inválido.'
  if (n.includes('/') || n.includes('\0')) return 'O nome não pode ter "/".'
  if (n.length > 255) return 'Nome longo demais.'
  return null
}
