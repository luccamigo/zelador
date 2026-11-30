import type { AppEnvVar, AppSpec } from '@capataz/shared'
import { randomBytes } from 'node:crypto'
import { stringify } from 'yaml'
import { ApiFailure } from '../errors.js'

export const MASK = '••••••'

/** Volume nomeado ou pasta dentro do stack para um caminho do container (ex.: /var/lib/app → data-var-lib-app). */
export function volumeKey(target: string) {
  return `data${target.replace(/[^a-zA-Z0-9]+/g, '-').replace(/-+$/, '')}`.slice(0, 60)
}

function bindIp(bind: AppSpec['ports'][number]['bind'], tailscaleIp: string | null) {
  if (bind === 'all') return ''
  if (bind === 'tailscale' && tailscaleIp) return `${tailscaleIp}:`
  // Sem IP do Tailscale configurado, "tailscale" cai para o mais restrito.
  return '127.0.0.1:'
}

/**
 * Compose gerado para apps de imagem/git/upload: um serviço "app", .env com as variáveis,
 * portas com bind explícito, volumes declarados e limites. Fonte "compose" usa o texto do usuário.
 */
export function generateCompose(spec: AppSpec, image: string, tailscaleIp: string | null): string {
  if (spec.source.type === 'compose') return spec.source.compose
  const service: Record<string, unknown> = {
    image,
    restart: 'unless-stopped',
    env_file: ['.env'],
    labels: { 'capataz.app': spec.name },
  }
  if (spec.ports.length) {
    service.ports = spec.ports.map(
      (p) => `${bindIp(p.bind, tailscaleIp)}${p.host}:${p.container}${p.protocol === 'udp' ? '/udp' : ''}`,
    )
  }
  const named: Record<string, object> = {}
  if (spec.volumes.length) {
    service.volumes = spec.volumes.map((v) => {
      const key = volumeKey(v.target)
      if (v.kind === 'volume') {
        named[key] = {}
        return `${key}:${v.target}`
      }
      return `./data/${key}:${v.target}`
    })
  }
  if (spec.memoryMb || spec.cpus) {
    service.deploy = {
      resources: {
        limits: {
          ...(spec.memoryMb ? { memory: `${spec.memoryMb}M` } : {}),
          ...(spec.cpus ? { cpus: String(spec.cpus) } : {}),
        },
      },
    }
  }
  const doc: Record<string, unknown> = { services: { app: service } }
  if (Object.keys(named).length) doc.volumes = named
  return `# Gerado pelo Capataz a partir da spec do app "${spec.name}" (capataz.json). Edite pelo painel.\n${stringify(doc)}`
}

/** Valor seguro para .env do compose: aspas simples são literais; com aspa simples, usa aspas duplas escapadas. */
function quote(value: string) {
  if (/[\r\n]/.test(value)) throw new ApiFailure('invalid_input', 'valores de variáveis não podem ter quebra de linha')
  if (!value.includes("'")) return `'${value}'`
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '$$$$')}"`
}

export function parseEnvFile(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of text.split('\n')) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim())
    if (!m) continue
    let v = m[2]!
    if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1)
    else if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).replace(/\$\$/g, '$').replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    out.set(m[1]!, v)
  }
  return out
}

/**
 * Monta o .env. Segredos: gerados quando pedidos; mantidos do .env atual quando a UI devolve só a máscara.
 * Devolve também a spec "limpa" (sem valor de segredo) para ir ao git.
 */
export function buildEnv(env: AppEnvVar[], current: Map<string, string>) {
  const lines: string[] = ['# Gerado pelo Capataz. Fica só no servidor (fora do git).']
  const stored: AppEnvVar[] = []
  for (const v of env) {
    let value = v.value
    if (v.generate && (value === undefined || value === '' || value === MASK)) {
      value = current.get(v.key) ?? randomBytes(24).toString('base64url')
    } else if (value === MASK || value === undefined) {
      value = current.get(v.key) ?? ''
    }
    lines.push(`${v.key}=${quote(value)}`)
    const secret = v.secret || Boolean(v.generate)
    stored.push({ key: v.key, secret, ...(v.generate ? { generate: true } : {}), ...(secret ? {} : { value }) })
  }
  return { content: lines.join('\n') + '\n', stored }
}

/** Spec para mostrar: valores de segredo viram máscara. */
export function maskSpec(spec: AppSpec): AppSpec {
  return { ...spec, env: spec.env.map((v) => (v.secret || v.generate ? { ...v, value: MASK } : v)) }
}
