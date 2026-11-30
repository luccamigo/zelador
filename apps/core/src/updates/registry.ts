// Consulta de tags no registry (API de distribuição OCI), anônima: Docker Hub, GHCR, Quay, lscr…
// Só leitura de metadados públicos; nada é baixado.

export type ImageRef = { registry: string; repo: string; tag: string }

/** "jellyfin/jellyfin:10.10.7" → registry-1.docker.io / jellyfin/jellyfin / 10.10.7. Digest fixo (@sha256) → null. */
export function parseImageRef(image: string): ImageRef | null {
  if (image.includes('@')) return null
  let rest = image
  let registry = 'registry-1.docker.io'
  const first = rest.split('/')[0]!
  if (rest.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost')) {
    registry = first
    rest = rest.slice(first.length + 1)
  }
  const colon = rest.lastIndexOf(':')
  const tag = colon > rest.lastIndexOf('/') ? rest.slice(colon + 1) : 'latest'
  let repo = colon > rest.lastIndexOf('/') ? rest.slice(0, colon) : rest
  if (registry === 'docker.io' || registry === 'index.docker.io') registry = 'registry-1.docker.io'
  if (registry === 'registry-1.docker.io' && !repo.includes('/')) repo = `library/${repo}`
  // lscr.io é um apelido da linuxserver para o GHCR.
  if (registry === 'lscr.io') registry = 'ghcr.io'
  return { registry, repo, tag }
}

const PRERELEASE = /(alpha|beta|rc|dev|nightly|pre|preview|snapshot|unstable|test)/i

type Version = { v: string; nums: number[]; suffix: string; flavor: string; build: number[] }

/** "v1.2.3-ls45" → v, [1,2,3], sufixo "-ls45" (sabor "-ls#", build [45]). Tag sem número (latest, stable) → null. */
export function parseVersion(tag: string): Version | null {
  const m = /^(v?)(\d+(?:\.\d+){0,3})(.*)$/.exec(tag)
  if (!m) return null
  const suffix = m[3]!
  return {
    v: m[1]!,
    nums: m[2]!.split('.').map(Number),
    suffix,
    flavor: suffix.replace(/\d+/g, '#'),
    build: (suffix.match(/\d+/g) ?? []).map(Number),
  }
}

const cmp = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d) return d
  }
  return 0
}

/**
 * A versão mais nova do mesmo "jeito" da atual: mesmo prefixo v, mesma quantidade de números
 * (2.5 não vira 2.5.9) e mesmo sabor de sufixo (-alpine continua -alpine). Pré-lançamentos ficam
 * de fora, a não ser que a atual já seja um.
 */
export function newerTag(current: string, tags: string[]): { tag: string; major: boolean; minorTag: string | null } | null {
  const cur = parseVersion(current)
  if (!cur) return null
  const allowPre = PRERELEASE.test(cur.suffix)
  let best: Version | null = null
  let bestTag = ''
  let sameMajor: Version | null = null
  let sameMajorTag: string | null = null
  for (const t of tags) {
    const p = parseVersion(t)
    if (!p || p.v !== cur.v || p.nums.length !== cur.nums.length || p.flavor !== cur.flavor) continue
    if (!allowPre && PRERELEASE.test(p.suffix)) continue
    const c = cmp(p.nums, cur.nums) || cmp(p.build, cur.build)
    if (c <= 0) continue
    if (!best || (cmp(p.nums, best.nums) || cmp(p.build, best.build)) > 0) {
      best = p
      bestTag = t
    }
    if (p.nums[0] === cur.nums[0] && (!sameMajor || (cmp(p.nums, sameMajor.nums) || cmp(p.build, sameMajor.build)) > 0)) {
      sameMajor = p
      sameMajorTag = t
    }
  }
  // minorTag: a mais nova sem mudar o primeiro número (o que a atualização automática "versão menor" usa).
  return best ? { tag: bestTag, major: best.nums[0] !== cur.nums[0], minorTag: sameMajorTag } : null
}

type Fetch = typeof fetch

const MAX_BODY = 5 * 1024 * 1024
/** Domínio registrável (os dois últimos rótulos): registry-1.docker.io e auth.docker.io são do mesmo dono. */
const site = (host: string) => host.split('.').slice(-2).join('.')
/** Só HTTPS, sem seguir redirecionamento e sem ir para outro dono (nada de mandar o core para a rede interna). */
function safeUrl(u: string, registry: string): URL {
  const url = new URL(u)
  const allowed = new Set([site(registry), 'docker.io', 'ghcr.io', 'quay.io', 'gcr.io', 'pkg.dev'])
  if (url.protocol !== 'https:' || !allowed.has(site(url.hostname)) || /^[\d.]+$|^\[/.test(url.hostname)) {
    throw new Error(`endereço recusado na consulta ao registry: ${url.host}`)
  }
  return url
}
/** JSON com teto de tamanho: um registry malicioso não enche a memória do core. */
async function jsonCapped(res: Response): Promise<unknown> {
  const reader = res.body?.getReader()
  if (!reader) return null
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY) {
      await reader.cancel()
      throw new Error('resposta grande demais do registry')
    }
    chunks.push(value)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/** Lista as tags (com o desafio de token anônimo do registry). Até 10 páginas de 1000. */
export async function listTags(ref: ImageRef, fetchImpl: Fetch = fetch): Promise<string[]> {
  // Docker Hub: a lista do registry vem em ordem alfabética (repos com 10 mil tags estouram o limite).
  // A API do Hub ordena pela mais recente: as 300 últimas bastam para achar a versão nova.
  if (ref.registry === 'registry-1.docker.io') return hubTags(ref.repo, fetchImpl)
  let url: string | null = `https://${ref.registry}/v2/${ref.repo}/tags/list?n=1000`
  let token: string | null = null
  const tags: string[] = []
  const opts = (auth: string | null): RequestInit => ({ headers: auth ? { authorization: `Bearer ${auth}` } : {}, redirect: 'error', signal: AbortSignal.timeout(15_000) })
  for (let page = 0; url && page < 10; page++) {
    let res: Response = await fetchImpl(safeUrl(url, ref.registry), opts(token))
    if (res.status === 401 && !token) {
      token = await anonymousToken(res.headers.get('www-authenticate'), fetchImpl, ref.registry)
      if (!token) throw new Error(`${ref.registry} pede login para listar ${ref.repo}`)
      res = await fetchImpl(safeUrl(url, ref.registry), opts(token))
    }
    if (!res.ok) throw new Error(`${ref.registry} respondeu ${res.status} para ${ref.repo}`)
    const body = (await jsonCapped(res)) as { tags?: string[] | null }
    tags.push(...(body?.tags ?? []).filter((t): t is string => typeof t === 'string'))
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1]
    // Próxima página só no mesmo registry.
    url = next ? new URL(next, `https://${ref.registry}`).toString() : null
    if (url && new URL(url).host !== ref.registry) url = null
  }
  return tags
}

async function anonymousToken(challenge: string | null, fetchImpl: Fetch, registry: string): Promise<string | null> {
  if (!challenge?.toLowerCase().startsWith('bearer ')) return null
  const params = Object.fromEntries([...challenge.slice(7).matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]))
  if (!params.realm) return null
  const u = safeUrl(params.realm, registry)
  if (params.service) u.searchParams.set('service', params.service)
  if (params.scope) u.searchParams.set('scope', params.scope)
  const res = await fetchImpl(u, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
  if (!res.ok) return null
  const j = ((await jsonCapped(res)) ?? {}) as { token?: string; access_token?: string }
  return j.token ?? j.access_token ?? null
}

async function hubTags(repo: string, fetchImpl: Fetch): Promise<string[]> {
  const tags: string[] = []
  let url: string | null = `https://hub.docker.com/v2/repositories/${repo}/tags?page_size=100&ordering=last_updated`
  for (let page = 0; url && page < 3; page++) {
    const res: Response = await fetchImpl(safeUrl(url, 'hub.docker.com'), { redirect: 'error', signal: AbortSignal.timeout(15_000) })
    if (!res.ok) throw new Error(`Docker Hub respondeu ${res.status} para ${repo}`)
    const body = ((await jsonCapped(res)) ?? {}) as { results?: { name: string }[]; next?: string | null }
    tags.push(...(body.results ?? []).map((r) => r.name).filter((t): t is string => typeof t === 'string'))
    url = body.next && new URL(body.next).host === 'hub.docker.com' ? body.next : null
  }
  return tags
}
