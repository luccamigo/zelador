import { LOCAL_HOST_ID, NODE_PROTOCOL, type HostSummary, type Role } from '@capataz/shared'
import type { Db } from '../db.js'
import { ApiFailure } from '../errors.js'
import { fetchRootCa, nodeRequest, nodeStream, type NodeTarget } from './client.js'
import { caFingerprint, pairingMac, pairingProof } from './node.js'
import { randomBytes, timingSafeEqual } from 'node:crypto'

type HostRow = {
  id: string
  name: string
  url: string
  ca_pem: string | null
  token: string
  status: HostSummary['status']
  version: string | null
  last_seen: number | null
  last_error: string | null
  summary_json: string | null
}

type NodeInfo = {
  name: string
  version: string
  protocol: number
  containersRunning: number
  containersTotal: number
  firingAlerts: number
}

/** Quem está agindo, para o nó reaplicar a política com o papel certo. */
export type ForwardActor = { username: string; role: Role; channel: 'ui' | 'mcp' }

export const actorHeader = (a: ForwardActor) => Buffer.from(JSON.stringify(a)).toString('base64url')

/**
 * Lado do painel: servidores pareados, chamadas encaminhadas e poll de saúde.
 * O painel aplica o RBAC; o nó reaplica a política (protegido, confirmação, destrutivo).
 */
export class HubService {
  private timer: NodeJS.Timeout | undefined

  constructor(
    private readonly db: Db,
    private readonly self: { hubName: string; version: string; local: () => Promise<Omit<NodeInfo, 'protocol'>> },
    private readonly opts: { allowHttp?: boolean } = {},
  ) {}

  private row(id: string): HostRow {
    const r = this.db.prepare('select * from hosts where id = ?').get(id) as HostRow | undefined
    if (!r) throw new ApiFailure('not_found', `servidor "${id}" não está pareado`)
    return r
  }

  private target(r: HostRow): NodeTarget {
    return { url: r.url, caPem: r.ca_pem, token: r.token }
  }

  isRemote(hostId: string) {
    return hostId !== LOCAL_HOST_ID
  }

  async list(): Promise<HostSummary[]> {
    const local = await this.self.local().catch(() => null)
    const rows = this.db.prepare('select * from hosts order by name').all() as HostRow[]
    return [
      {
        id: LOCAL_HOST_ID,
        name: local?.name ?? 'este servidor',
        local: true,
        url: null,
        status: 'online',
        version: this.self.version,
        lastSeen: Date.now(),
        lastError: null,
        containersRunning: local?.containersRunning ?? null,
        containersTotal: local?.containersTotal ?? null,
        firingAlerts: local?.firingAlerts ?? null,
      },
      ...rows.map((r) => {
        const s = r.summary_json ? (JSON.parse(r.summary_json) as NodeInfo) : null
        return {
          id: r.id,
          name: r.name,
          local: false,
          url: r.url,
          status: r.status,
          version: r.version,
          lastSeen: r.last_seen,
          lastError: r.last_error,
          containersRunning: s?.containersRunning ?? null,
          containersTotal: s?.containersTotal ?? null,
          firingAlerts: s?.firingAlerts ?? null,
        }
      }),
    ]
  }

  async add(name: string, url: string, code: string): Promise<HostSummary> {
    if (name === LOCAL_HOST_ID) throw new ApiFailure('invalid_input', `"${LOCAL_HOST_ID}" é reservado para este servidor`)
    if (this.db.prepare('select 1 from hosts where name = ? or id = ?').get(name, name)) {
      throw new ApiFailure('conflict', `já existe um servidor chamado ${name}`)
    }
    const base = url.replace(/\/+$/, '')
    const caPem = await fetchRootCa(base, this.opts.allowHttp).catch((err) => {
      throw new ApiFailure('conflict', `não consegui conectar em ${base}: ${err.message}`)
    })
    // Nem o código nem a prova saem daqui: vai um HMAC com nonce, e a resposta do nó também é conferida.
    const proof = pairingProof(code, caFingerprint(caPem))
    const nonce = randomBytes(16).toString('hex')
    const mac = pairingMac(proof, 'hub', nonce, this.self.hubName)
    const res = await nodeRequest({ url: base, caPem }, 'POST', '/api/node/pair', { nonce, mac, hubName: this.self.hubName }, {}, this.opts).catch(
      (err: Error) => {
        throw new ApiFailure('conflict', `a conexão com ${base} não confere com a CA publicada: ${err.message}`)
      },
    )
    if (res.status !== 200) {
      const msg = (res.body as { error?: string } | null)?.error ?? `HTTP ${res.status}`
      throw new ApiFailure(res.status === 403 ? 'forbidden' : 'conflict', `pareamento recusado: ${msg}`)
    }
    const info = res.body as { token: string; nodeMac?: string; name: string; version: string; protocol: number }
    const expected = Buffer.from(pairingMac(proof, 'node', nonce, String(info.token)), 'hex')
    const got = Buffer.from(typeof info.nodeMac === 'string' ? info.nodeMac : '', 'hex')
    if (typeof info.token !== 'string' || !/^cpn_[\w-]{20,}$/.test(info.token) || got.length !== expected.length || !timingSafeEqual(got, expected)) {
      throw new ApiFailure('conflict', `${base} respondeu, mas não provou que é o servidor do código (possível interceptação): pareamento recusado`)
    }
    if (info.protocol !== NODE_PROTOCOL) {
      throw new ApiFailure('conflict', `versão incompatível: o servidor fala o protocolo ${info.protocol}, o painel o ${NODE_PROTOCOL}`)
    }
    this.db
      .prepare(
        "insert into hosts (id, name, url, ca_pem, token, status, version, last_seen, created_at) values (?, ?, ?, ?, ?, 'online', ?, ?, ?)",
      )
      .run(name, name, base, caPem, info.token, info.version, Date.now(), Date.now())
    await this.poll(name)
    return (await this.list()).find((h) => h.id === name)!
  }

  remove(id: string) {
    this.row(id)
    this.db.prepare('delete from hosts where id = ?').run(id)
  }

  /** Encaminha uma requisição a um nó, como `actor`. Erros de rede viram 409 "offline". */
  async forward(id: string, method: string, path: string, actor: ForwardActor, body?: unknown) {
    const r = this.row(id)
    try {
      return await nodeRequest(this.target(r), method, path, body, { 'x-capataz-actor': actorHeader(actor) }, this.opts)
    } catch (err) {
      this.markOffline(id, err instanceof Error ? err.message : String(err))
      throw new ApiFailure('conflict', `${r.name} está offline: ${err instanceof Error ? err.message : err}`)
    }
  }

  /** Encaminha em stream (arquivos e pacotes), como `actor`. */
  async stream(id: string, method: string, path: string, actor: ForwardActor, headers: Record<string, string>, body: ReadableStream<Uint8Array> | null) {
    const r = this.row(id)
    try {
      return await nodeStream(this.target(r), method, path, { ...headers, 'x-capataz-actor': actorHeader(actor) }, body, this.opts)
    } catch (err) {
      this.markOffline(id, err instanceof Error ? err.message : String(err))
      throw new ApiFailure('conflict', `${r.name} está offline: ${err instanceof Error ? err.message : err}`)
    }
  }

  /** Dados para abrir um WebSocket encaminhado. */
  wsTarget(id: string) {
    return this.target(this.row(id))
  }

  private markOffline(id: string, error: string) {
    this.db.prepare("update hosts set status = 'offline', last_error = ? where id = ?").run(error.slice(0, 300), id)
  }

  async poll(id?: string) {
    const rows = (id ? [this.row(id)] : (this.db.prepare('select * from hosts').all() as HostRow[]))
    await Promise.all(
      rows.map(async (r) => {
        try {
          // O poll age como leitor sem nome: só lê o resumo.
          const monitor = actorHeader({ username: 'monitor', role: 'viewer', channel: 'ui' })
          const res = await nodeRequest(this.target(r), 'GET', '/api/node/info', undefined, { 'x-capataz-actor': monitor }, {
            ...this.opts,
            timeoutMs: 8000,
          })
          if (res.status !== 200) throw new Error(`HTTP ${res.status}`)
          const info = res.body as NodeInfo
          const status = info.protocol === NODE_PROTOCOL ? 'online' : 'offline'
          this.db
            .prepare('update hosts set status = ?, version = ?, last_seen = ?, last_error = ?, summary_json = ? where id = ?')
            .run(status, info.version, Date.now(), status === 'online' ? null : 'protocolo incompatível', JSON.stringify(info), r.id)
        } catch (err) {
          this.markOffline(r.id, err instanceof Error ? err.message : String(err))
        }
      }),
    )
  }

  start(intervalMs = 30_000) {
    this.timer = setInterval(() => void this.poll(), intervalMs)
    this.timer.unref()
  }

  stop() {
    clearInterval(this.timer)
  }
}
