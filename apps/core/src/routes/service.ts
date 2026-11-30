import type { AppRoute } from '@capataz/shared'
import { existsSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { join } from 'node:path'
import type { HostAdapter } from '../docker/host.js'
import { ApiFailure } from '../errors.js'
import type { StackService } from '../stacks/service.js'

export const LABEL = /^[a-z0-9]([a-z0-9-]{0,40}[a-z0-9])?$/
const RESERVED = new Set(['capataz', 'painel', 'www', 'api', 'localhost'])
const FILE = 'capataz-apps.caddy'

export type RouteConfig = {
  /** Domínio dos apps: cada endereço é <nome>.<domínio> (ex.: jellyfin.100-64-0-10.sslip.io). */
  domain: string
  /** Pasta que o Caddy importa (montada só leitura nele). */
  appsDir: string
  /** Container do Caddy, para validar e recarregar a configuração. */
  caddyContainer: string
  /** Para onde o Caddy encaminha: o IP do servidor no Tailscale. */
  upstreamHost: string
  /** Porta HTTPS publicada pelo Caddy (443 = endereço sem porta). */
  httpsPort: number
}

/** O domínio padrão: sslip.io responde o próprio IP que está no nome, sem configurar DNS. */
export const defaultDomain = (ip: string) => `${ip.replaceAll('.', '-')}.sslip.io`

/** Algo escuta nessa porta? (do ponto de vista dos containers do Capataz, igual ao Caddy) */
export function tcpProbe(host: string, port: number, timeoutMs = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host, port })
    const done = (ok: boolean) => {
      s.destroy()
      resolve(ok)
    }
    s.setTimeout(timeoutMs, () => done(false))
    s.once('connect', () => done(true))
    s.once('error', () => done(false))
  })
}

/**
 * Endereços HTTPS para os apps, servidos pelo Caddy do Capataz com a CA interna dele.
 * Os endereços ficam no capataz.json de cada stack (versionado); o Capataz gera um arquivo
 * que o Caddy importa, valida e recarrega. Se a validação falhar, volta o arquivo anterior.
 */
export class RouteService {
  constructor(
    private readonly stacks: StackService,
    private readonly host: HostAdapter,
    readonly cfg: RouteConfig,
    private readonly probe: (host: string, port: number) => Promise<boolean> = tcpProbe,
  ) {}

  url(label: string) {
    return `https://${label}.${this.cfg.domain}${this.cfg.httpsPort === 443 ? '' : `:${this.cfg.httpsPort}`}`
  }

  async list(): Promise<AppRoute[]> {
    const out: AppRoute[] = []
    for (const s of await this.stacks.list()) {
      for (const r of (await this.stacks.settings(s.name)).routes ?? []) {
        out.push({ stack: s.name, host: r.host, port: r.port, fqdn: `${r.host}.${this.cfg.domain}`, url: this.url(r.host), upstream: `${this.cfg.upstreamHost}:${r.port}` })
      }
    }
    return out.sort((a, b) => a.host.localeCompare(b.host))
  }

  render(routes: AppRoute[]) {
    const head = '# Gerado pelo Capataz (endereços HTTPS dos apps). Não edite: mude pelo painel.\n'
    const domainOk = /^[a-z0-9.-]+$/i.test(this.cfg.domain) && /^[\d.]+$|^[a-z0-9.-]+$/i.test(this.cfg.upstreamHost)
    // Segunda barreira contra injeção de diretivas: só nome e porta no formato exato chegam ao arquivo.
    const safe = routes.filter((r) => domainOk && LABEL.test(r.host) && Number.isInteger(r.port) && r.port >= 1 && r.port <= 65535)
    return head + safe.map((r) => `${r.host}.${this.cfg.domain} {\n\ttls internal\n\treverse_proxy ${this.cfg.upstreamHost}:${r.port}\n}\n`).join('\n')
  }

  /** Troca os endereços de um stack: valida nomes e portas, grava, valida no Caddy e recarrega. */
  async set(stack: string, routes: { host: string; port: number }[], author: string): Promise<AppRoute[]> {
    const seen = new Set<string>()
    for (const r of routes) {
      if (!LABEL.test(r.host)) throw new ApiFailure('invalid_input', `nome "${r.host}": use letras minúsculas, números e hífen`)
      if (RESERVED.has(r.host)) throw new ApiFailure('invalid_input', `o nome "${r.host}" é reservado`)
      if (seen.has(r.host)) throw new ApiFailure('invalid_input', `o nome "${r.host}" aparece duas vezes`)
      seen.add(r.host)
    }
    const others = (await this.list()).filter((r) => r.stack !== stack)
    const clash = others.find((o) => seen.has(o.host))
    if (clash) throw new ApiFailure('conflict', `${clash.fqdn} já é do stack ${clash.stack}`)
    for (const r of routes) {
      if (!(await this.probe(this.cfg.upstreamHost, r.port))) {
        throw new ApiFailure(
          'conflict',
          `nada responde em ${this.cfg.upstreamHost}:${r.port}. A porta precisa estar publicada no IP do Tailscale (ou em todas as interfaces); "127.0.0.1" o Caddy não alcança`,
        )
      }
    }
    const before = (await this.stacks.settings(stack)).routes ?? []
    await this.stacks.updateSettings(stack, { routes }, author, `Endereços HTTPS de ${stack}: ${routes.map((r) => `${r.host}→${r.port}`).join(', ') || 'nenhum'}`)
    try {
      await this.apply()
    } catch (err) {
      await this.stacks.updateSettings(stack, { routes: before }, author, `Volta os endereços HTTPS de ${stack} (o Caddy recusou)`)
      await this.apply().catch(() => {})
      throw err
    }
    return (await this.list()).filter((r) => r.stack === stack)
  }

  /** Gera o arquivo, valida com o Caddy e recarrega. Se o Caddy recusar, devolve o arquivo anterior. */
  async apply() {
    const path = join(this.cfg.appsDir, FILE)
    const next = this.render(await this.list())
    const prev = existsSync(path) ? await readFile(path, 'utf8') : null
    if (prev === next) return false
    await writeFile(`${path}.tmp`, next)
    await rename(`${path}.tmp`, path)
    const caddy = (args: string[]) => this.host.execCapture(this.cfg.caddyContainer, ['caddy', ...args, '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile'])
    const v = await caddy(['validate'])
    if (v.code !== 0) {
      if (prev !== null) await writeFile(path, prev)
      throw new ApiFailure('conflict', `o Caddy recusou a configuração: ${(v.stderr || v.stdout).trim().split('\n').at(-1)}`)
    }
    const r = await caddy(['reload'])
    if (r.code !== 0) throw new ApiFailure('conflict', `o Caddy não recarregou: ${(r.stderr || r.stdout).trim().split('\n').at(-1)}`)
    return true
  }
}
