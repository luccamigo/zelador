import type { ComposeIssue } from '@capataz/shared'
import { posix } from 'node:path'

// Pastas do host que, montadas num container, dão a ele controle sobre a máquina (ou sobre o Docker).
const SYSTEM_PREFIXES = ['/etc', '/var', '/run', '/usr', '/root', '/home', '/boot', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/proc', '/sys', '/dev', '/opt', '/snap']
// Arquivos do host que dá para montar só leitura sem risco (relógio, fuso).
const SAFE_READONLY = new Set(['/etc/localtime', '/etc/timezone'])
// Portas que as rotas antigas do Cloudflare Tunnel ainda encaminham para a internet (vale também em 127.0.0.1).
const TUNNEL_PORTS = new Set([3000, 8080])

/** Contexto para julgar montagens: a raiz dos stacks e a pasta-base deste stack. */
export type AnalyzeContext = { stacksRoot?: string; projectDir?: string }

type Port = { published?: string | number | null; target?: number | string; host_ip?: string | null }
type Volume = { type?: string; source?: string; read_only?: boolean; target?: string }
type Service = {
  image?: string
  container_name?: string
  privileged?: boolean
  network_mode?: string
  pid?: string
  ipc?: string
  uts?: string
  cgroup?: string
  userns_mode?: string
  cap_add?: string[]
  devices?: unknown[]
  device_cgroup_rules?: unknown[]
  security_opt?: string[]
  volumes?: (string | Volume)[]
  volumes_from?: unknown[]
  ports?: (string | number | Port)[]
  networks?: Record<string, unknown> | string[]
  build?: { privileged?: boolean; network?: string } | string
}
type TopVolume = { driver?: string; driver_opts?: Record<string, string> }
type TopNetwork = { external?: boolean; name?: string }
type TopFile = { file?: string }
type Doc = {
  services?: Record<string, Service>
  volumes?: Record<string, TopVolume | null>
  networks?: Record<string, TopNetwork | null>
  secrets?: Record<string, TopFile | null>
  configs?: Record<string, TopFile | null>
}

/** Converte "127.0.0.1:8080:80/tcp", "8080:80" ou "80" no formato longo. */
export function parsePort(p: string | number | Port): Port {
  if (typeof p === 'object') return p
  const spec = String(p).split('/')[0] ?? ''
  const parts = spec.split(':')
  if (parts.length === 1) return { target: parts[0] }
  if (parts.length === 2) return { published: parts[0], target: parts[1] }
  return { host_ip: parts.slice(0, -2).join(':'), published: parts.at(-2), target: parts.at(-1) }
}

function parseVolume(v: string | Volume): Volume {
  if (typeof v === 'object') return v
  const parts = v.split(':')
  const source = parts[0] ?? ''
  return { type: source.startsWith('/') || source.startsWith('.') ? 'bind' : 'volume', source, read_only: parts[2]?.split(',').includes('ro') }
}

// "/." e "/srv/../" chegam assim do `docker compose config`, e o Docker monta a raiz: normaliza antes de julgar.
const norm = (p: string) => {
  const n = posix.normalize(p)
  return n.length > 1 ? n.replace(/\/+$/, '') : n
}
const isUnderOrEqual = (p: string, dir: string) => p === dir || p.startsWith(dir === '/' ? '/' : `${dir}/`)

/** Montagem de host perigosa: a raiz, pasta do sistema, a raiz dos stacks (ou acima dela) ou a pasta de outro stack. */
function sensitiveBind(source: string, readOnly: boolean, ctx: AnalyzeContext): string | null {
  const p = norm(source)
  if (readOnly && SAFE_READONLY.has(p)) return null
  if (p === '/') return 'a raiz do host'
  // Dentro da pasta-base do próprio stack (ex.: /opt/homeassistant-stack/config) é dado do app, não do sistema.
  const own = ctx.projectDir ? norm(ctx.projectDir) : null
  if (own && own !== '/' && !SYSTEM_PREFIXES.includes(own) && isUnderOrEqual(p, own) && p !== own) return null
  const sys = SYSTEM_PREFIXES.find((s) => isUnderOrEqual(p, s))
  if (sys) return `pasta do sistema (${sys})`
  if (ctx.stacksRoot) {
    const root = norm(ctx.stacksRoot)
    if (isUnderOrEqual(root, p)) return 'a pasta de todos os stacks (com o .git e os .env deles)'
    if (ctx.projectDir && isUnderOrEqual(p, root) && !isUnderOrEqual(p, norm(ctx.projectDir))) return 'a pasta de outro stack'
  }
  return null
}

/** Sem tag, ou com :latest, e sem digest: a próxima atualização pode trocar o app sem aviso. */
function unpinned(image: string) {
  if (image.includes('@sha256:')) return false
  const last = image.split('/').at(-1) ?? image
  return !last.includes(':') || last.endsWith(':latest')
}

/**
 * Problemas de um compose. Deve receber o compose JÁ RESOLVIDO pelo `docker compose config` (merge keys,
 * extends, include e variáveis aplicados); o YAML cru esconde coisas.
 * "danger" = dá ao container poder sobre o host ou sobre o Docker, ou expõe porta para a internet.
 */
export function analyzeCompose(doc: unknown, ctx: AnalyzeContext = {}): ComposeIssue[] {
  const top = (doc ?? {}) as Doc
  const services = top.services ?? {}
  const topVolumes = top.volumes ?? {}
  const topNetworks = top.networks ?? {}
  const issues: ComposeIssue[] = []
  const add = (level: ComposeIssue['level'], service: string, message: string) => issues.push({ level, service, message })

  for (const [name, s] of Object.entries(services)) {
    if (!s || typeof s !== 'object') continue
    if (s.image && unpinned(s.image)) add('warning', name, `imagem sem versão fixa (${s.image})`)
    if (s.privileged) add('danger', name, 'privileged: true (acesso total ao host)')
    for (const [key, value] of [
      ['network_mode', s.network_mode],
      ['pid', s.pid],
      ['ipc', s.ipc],
      ['uts', s.uts],
      ['cgroup', s.cgroup],
      ['userns_mode', s.userns_mode],
    ] as const) {
      // host = do próprio servidor; container:X = de outro container (ex.: do painel). service:X (do mesmo stack) é normal.
      if (value === 'host' || String(value ?? '').startsWith('container:')) add('danger', name, `${key}: ${value}`)
    }
    if (s.cap_add?.length) add('danger', name, `cap_add: ${s.cap_add.join(', ')}`)
    if (s.devices?.length) add('danger', name, `devices: ${s.devices.length} dispositivo(s) do host`)
    if (s.device_cgroup_rules?.length) add('danger', name, 'device_cgroup_rules (acesso a dispositivos do host)')
    for (const opt of s.security_opt ?? []) {
      if (/unconfined|label[:=]disable|systempaths/.test(String(opt))) add('danger', name, `security_opt: ${opt}`)
    }
    if (s.volumes_from?.length) add('danger', name, 'volumes_from (usa as montagens de outro container)')
    if (s.container_name && /^capataz([-_]|$)/.test(s.container_name)) add('danger', name, `container_name ${s.container_name} (nome reservado do Capataz)`)
    if (typeof s.build === 'object' && s.build) {
      if (s.build.privileged) add('danger', name, 'build privilegiado')
      if (s.build.network === 'host') add('danger', name, 'build com rede do host')
    }
    for (const raw of s.volumes ?? []) {
      const v = parseVolume(raw)
      let source = v.source
      let kind = v.type
      // Volume nomeado com driver_opts de bind é, na prática, uma montagem do host.
      if (kind === 'volume' && source) {
        const opts = topVolumes[source]?.driver_opts ?? {}
        if (opts.device && (/bind/.test(opts.o ?? '') || opts.type === 'none')) {
          source = opts.device
          kind = 'bind'
        }
      }
      if (kind === 'bind' && source?.startsWith('/')) {
        const why = sensitiveBind(source, Boolean(v.read_only), ctx)
        if (why) add('danger', name, `monta ${norm(source)} do host: ${why}`)
      }
    }
    const nets = Array.isArray(s.networks) ? s.networks : Object.keys(s.networks ?? {})
    for (const n of nets) {
      const real = topNetworks[n]?.name ?? n
      // A rede interna do Capataz alcança o proxy do Docker: entrar nela é poder sobre o servidor.
      if (/^capataz([-_]|$)/.test(real) || n === 'host') add('danger', name, `rede ${real} (do Capataz: dá acesso ao Docker do servidor)`)
    }
    for (const raw of s.ports ?? []) {
      const p = parsePort(raw)
      const published = Number(String(p.published ?? '').split('-')[0])
      if (!published) continue
      if (TUNNEL_PORTS.has(published)) {
        add('danger', name, `porta ${published}: a rota antiga do Cloudflare Tunnel publica essa porta na internet (inclusive em 127.0.0.1)`)
        continue
      }
      const everywhere = !p.host_ip || p.host_ip === '0.0.0.0' || p.host_ip === '::'
      if (everywhere) add('warning', name, `porta ${published} aberta em todas as interfaces (LAN e IPv6)`)
    }
  }
  for (const [kind, defs] of [
    ['secrets', top.secrets],
    ['configs', top.configs],
  ] as const) {
    for (const [key, d] of Object.entries(defs ?? {})) {
      if (!d?.file?.startsWith('/')) continue
      const why =
        sensitiveBind(d.file, true, ctx) ?? (ctx.projectDir && !isUnderOrEqual(norm(d.file), norm(ctx.projectDir)) ? 'fora da pasta do stack' : null)
      if (why) add('danger', '-', `${kind}.${key} lê ${norm(d.file)} do host: ${why}`)
    }
  }
  return issues
}

export function dangers(issues: ComposeIssue[]): string[] {
  return issues.filter((i) => i.level === 'danger').map((i) => `${i.service}: ${i.message}`)
}
