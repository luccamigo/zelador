import { serve, type ServerType } from '@hono/node-server'
import { CAPATAZ_VERSION, CSRF_HEADER } from '@capataz/shared'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { createApp, type SetupState } from '../src/api/app.js'
import { loadConfig } from '../src/config.js'
import { openDb, type Db } from '../src/db.js'
import { HubService } from '../src/nodes/hub.js'
import { Hono } from 'hono'
import { createServer as createHttpsServer } from 'node:https'
import { CA_PATH } from '../src/nodes/client.js'
import { caFingerprint, createPairingCode } from '../src/nodes/node.js'
import { makeChain } from './tls-chain.js'
import { FakeHost } from './fake-host.js'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileService } from '../src/files/service.js'

const PASSWORD = 'senha-de-teste-longa'
const metrics = { snapshot: () => ({ intervalMs: 10_000, samples: [] }) }
const config = { ...loadConfig({}), dataDir: '/tmp/capataz-test' }

/** Nó de verdade, ouvindo HTTP numa porta livre (o painel fala com ele pela rede). */
async function startNode() {
  const db = openDb(':memory:')
  const host = new FakeHost()
  const filesDir = mkdtempSync(join(tmpdir(), 'capataz-node-files-'))
  writeFileSync(join(filesDir, 'filme.txt'), '0123456789')
  const files = new FileService(db, [{ id: 'dados', label: 'Dados', path: filesDir, mode: 'rw' }], host, null)
  const { app, injectWebSocket } = createApp({ db, host, stacks: null, apps: null, files, config, metrics, setup: { code: null } })
  const server: ServerType = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s))
  })
  injectWebSocket(server)
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { db, host, server, url, filesDir }
}

function startHub() {
  const db = openDb(':memory:')
  const host = new FakeHost()
  const hub = new HubService(
    db,
    {
      hubName: 'painel',
      version: CAPATAZ_VERSION,
      local: async () => ({ name: 'painel', version: CAPATAZ_VERSION, containersRunning: 2, containersTotal: 3, firingAlerts: 0 }),
    },
    { allowHttp: true },
  )
  const setup: SetupState = { code: 'ABCD-1234-EF56' }
  const { app, injectWebSocket } = createApp({ db, host, stacks: null, apps: null, hub, config, metrics, setup })
  return { db, host, hub, app, setup, injectWebSocket }
}

type Hub = ReturnType<typeof startHub>

function client(hub: Hub) {
  let cookie = ''
  const request = async (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
    const raw = typeof body === 'string'
    const res = await hub.app.request(path, {
      method,
      headers: {
        'content-type': raw ? 'application/octet-stream' : 'application/json',
        host: 'painel.local',
        ...(method === 'GET' ? {} : { [CSRF_HEADER]: '1' }),
        ...(cookie ? { cookie } : {}),
        ...extra,
      },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    })
    const setCookie = res.headers.get('set-cookie')
    if (setCookie) cookie = setCookie.split(';')[0]!
    const text = await res.text()
    const parsed: unknown = (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : text || null
    return { status: res.status, body: parsed as any, headers: res.headers }
  }
  return {
    get: (p: string, h?: Record<string, string>) => request('GET', p, undefined, h),
    post: (p: string, b?: unknown, h?: Record<string, string>) => request('POST', p, b, h),
    del: (p: string) => request('DELETE', p),
    cookie: () => cookie,
  }
}

const audit = (db: Db) =>
  db.prepare('select operation, decision, username, channel from audit_events order by id').all() as {
    operation: string
    decision: string
    username: string | null
    channel: string
  }[]

let node: Awaited<ReturnType<typeof startNode>>
let hub: Hub
let admin: ReturnType<typeof client>

beforeEach(async () => {
  node = await startNode()
  hub = startHub()
  admin = client(hub)
  expect((await admin.post('/api/setup', { code: hub.setup.code, username: 'admin', password: PASSWORD })).status).toBe(200)
})
afterEach(() => {
  node.server.close()
})

const pair = async () => {
  const res = await admin.post('/api/hosts', { name: 'nas', url: node.url, code: createPairingCode(node.db, '') })
  expect(res.status).toBe(201)
  return res.body
}

describe('pareamento', () => {
  it('código errado é recusado; o certo vale uma vez e traz o resumo do nó', async () => {
    const wrong = await admin.post('/api/hosts', { name: 'nas', url: node.url, code: 'AAAA-BBBB-CCCC' })
    expect(wrong.status).toBe(403)
    const added = await pair()
    expect(added).toMatchObject({ id: 'nas', status: 'online', containersRunning: 2, containersTotal: 3, local: false })
    const list = (await admin.get('/api/hosts')).body as { id: string }[]
    expect(list.map((h) => h.id)).toEqual(['local', 'nas'])
    // o nó guarda só o hash do token
    const stored = node.db.prepare('select token_hash from node_tokens').all() as { token_hash: string }[]
    expect(stored).toHaveLength(1)
    expect(stored[0]!.token_hash).not.toMatch(/^cpn_/)
  })

  it('sem token de nó válido, as rotas /api/node/* respondem 401', async () => {
    const res = await fetch(`${node.url}/api/node/info`, { headers: { authorization: 'Bearer cpn_falso' } })
    expect(res.status).toBe(401)
  })
})

describe('encaminhamento', () => {
  it('opera o nó como o usuário do painel; o nó audita quem foi', async () => {
    await pair()
    const list = await admin.post('/api/hosts/nas/ops/containers.list', {})
    expect(list.status).toBe(200)
    expect((list.body as { name: string }[]).map((c) => c.name)).toContain('jellyfin')
    expect((await admin.post('/api/hosts/nas/ops/container.restart', { ref: 'jellyfin' })).status).toBe(200)
    expect(node.host.calls).toContain('restart:jellyfin')
    expect(audit(node.db).at(-1)).toMatchObject({ operation: 'container.restart', decision: 'allow', username: 'admin@painel' })
  })

  it('o nó reaplica a política: protegido continua protegido', async () => {
    await pair()
    const res = await admin.post('/api/hosts/nas/ops/container.stop', { ref: 'capataz' })
    expect(res.status).toBe(403)
    expect(node.host.calls).not.toContain('stop:capataz')
  })

  it('confirmação nasce no nó e é aprovada pelo painel', async () => {
    await pair()
    const res = await admin.post('/api/hosts/nas/ops/container.remove', { ref: 'parado' })
    expect(res.status).toBe(202)
    const { confirmation } = res.body as { confirmation: { id: string; typeToConfirm: string } }
    const ok = await admin.post(`/api/hosts/nas/confirmations/${confirmation.id}/approve`, { typed: confirmation.typeToConfirm })
    expect(ok.status).toBe(200)
    expect(node.host.containers.has('parado')).toBe(false)
    expect((await admin.get(`/api/hosts/nas/confirmations/${confirmation.id}`)).body).toMatchObject({ status: 'approved', requestedBy: 'admin@painel' })
  })

  it('papel do painel vale por servidor: viewer não controla; sem papel no nó, nem vê', async () => {
    await pair()
    expect((await admin.post('/api/users', { username: 'leitor', password: PASSWORD, role: 'viewer' })).status).toBe(201)
    const viewer = client(hub)
    expect((await viewer.post('/api/auth/login', { username: 'leitor', password: PASSWORD })).status).toBe(200)
    expect((await viewer.post('/api/hosts/nas/ops/containers.list', {})).status).toBe(200)
    expect((await viewer.post('/api/hosts/nas/ops/container.restart', { ref: 'jellyfin' })).status).toBe(403)
    expect(node.host.calls).not.toContain('restart:jellyfin')

    // operador só do servidor local
    hub.db.prepare("update role_bindings set host_id = 'local' where user_id = (select id from users where username = 'leitor')").run()
    expect(((await viewer.get('/api/hosts')).body as { id: string }[]).map((h) => h.id)).toEqual(['local'])
    expect((await viewer.post('/api/hosts/nas/ops/containers.list', {})).status).toBe(403)
  })

  it('nó fora do ar: 409 claro e status offline', async () => {
    await pair()
    await new Promise<void>((r) => node.server.close(() => r()))
    const res = await admin.post('/api/hosts/nas/ops/containers.list', {})
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/offline/)
    expect(((await admin.get('/api/hosts')).body as { id: string; status: string }[]).find((h) => h.id === 'nas')?.status).toBe('offline')
  })

  it('logs de outro servidor chegam pelo WebSocket do painel', async () => {
    await pair()
    // o painel abre o WebSocket no nó com o token e o ator; aqui testamos a perna painel → nó direto
    const t = hub.hub.wsTarget('nas')
    const actor = Buffer.from(JSON.stringify({ username: 'admin', role: 'admin', channel: 'ui' })).toString('base64url')
    const ws = new WebSocket(`${node.url.replace('http', 'ws')}/ws/node/logs/jellyfin`, {
      headers: { authorization: `Bearer ${t.token}`, 'x-capataz-actor': actor, origin: node.url },
    })
    const first = await new Promise<string>((resolve, reject) => {
      ws.on('message', (d) => resolve(String(d)))
      ws.on('error', reject)
      ws.on('unexpected-response', (_q, r) => reject(new Error(`HTTP ${r.statusCode}`)))
    })
    ws.close()
    expect(first).toBe('linha 1\n')
  })

  it('o painel encaminha o WebSocket de logs, com sessão e Origin do painel', async () => {
    await pair()
    const server: ServerType = await new Promise((resolve) => {
      const x = serve({ fetch: hub.app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(x))
    })
    hub.injectWebSocket(server)
    const base = `127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      const ws = new WebSocket(`ws://${base}/ws/hosts/nas/logs/jellyfin`, {
        headers: { cookie: admin.cookie(), origin: `http://${base}` },
      })
      const first = await new Promise<string>((resolve, reject) => {
        ws.on('message', (d) => resolve(String(d)))
        ws.on('error', reject)
        ws.on('unexpected-response', (_q, r) => reject(new Error(`HTTP ${r.statusCode}`)))
      })
      ws.close()
      expect(first).toBe('linha 1\n')

      // sem sessão: recusado antes de abrir
      const anon = new WebSocket(`ws://${base}/ws/hosts/nas/logs/jellyfin`, { headers: { origin: `http://${base}` } })
      const status = await new Promise<number>((resolve) => anon.on('unexpected-response', (_q, r) => resolve(r.statusCode ?? 0)))
      expect(status).toBe(401)
    } finally {
      server.close()
    }
  })
})

describe('pareamento por HTTPS (cadeia como a do Caddy)', () => {
  /** Servidor HTTPS na frente de `target` que publica `rootPem` como CA, como o Caddy faz. */
  async function tlsFront(chain: ReturnType<typeof makeChain>, target: string) {
    const front = new Hono()
    front.get(CA_PATH, (c) => c.text(chain.rootPem))
    front.all('*', async (c) => {
      const url = new URL(c.req.url)
      const body = ['GET', 'HEAD'].includes(c.req.method) ? undefined : await c.req.arrayBuffer()
      return fetch(`${target}${url.pathname}${url.search}`, { method: c.req.method, headers: c.req.raw.headers, body })
    })
    const server: ServerType = await new Promise((resolve) => {
      const x = serve(
        { fetch: front.fetch, port: 0, hostname: '127.0.0.1', createServer: createHttpsServer, serverOptions: { key: chain.key, cert: chain.cert } },
        () => resolve(x),
      )
    })
    return { server, url: `https://127.0.0.1:${(server.address() as AddressInfo).port}` }
  }

  it('fixa a CA raiz (não a intermediária), e um intermediário com outra CA não consegue parear', async () => {
    const real = makeChain('nas')
    const mitm = makeChain('mitm')
    const front = await tlsFront(real, node.url)
    const evil = await tlsFront(mitm, node.url) // o atacante repassa tudo para o nó de verdade
    try {
      const code = createPairingCode(node.db, caFingerprint(real.rootPem))
      // pelo atacante: a prova sai calculada sobre a CA dele e o nó recusa (o código nunca trafega)
      const viaEvil = await admin.post('/api/hosts', { name: 'nas', url: evil.url, code })
      expect(viaEvil.status).toBe(403)
      expect(viaEvil.body.error).toMatch(/interceptação/)
      expect(node.db.prepare('select count(*) as n from node_tokens').get()).toEqual({ n: 0 })
      // direto: aceita, e a CA guardada é a raiz
      const ok = await admin.post('/api/hosts', { name: 'nas', url: front.url, code })
      expect(ok.status).toBe(201)
      expect(ok.body).toMatchObject({ status: 'online' })
      const stored = hub.db.prepare("select ca_pem from hosts where id = 'nas'").get() as { ca_pem: string }
      expect(caFingerprint(stored.ca_pem)).toBe(caFingerprint(real.rootPem))
      expect((await admin.post('/api/hosts/nas/ops/containers.list', {})).status).toBe(200)
    } finally {
      front.server.close()
      evil.server.close()
    }
  })
})

describe('arquivos de outro servidor pelo painel', () => {
  it('pré-visualiza com Range, baixa (auditado no nó) e envia; Leitor não envia', async () => {
    await pair()
    const q = '?root=dados&path=filme.txt'
    const part = await admin.get(`/api/hosts/nas/files/raw${q}`, { range: 'bytes=2-5' })
    expect(part.status).toBe(206)
    expect(part.body).toBe('2345')
    expect(part.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(part.headers.get('content-security-policy')).toContain('sandbox')

    const dl = await admin.get(`/api/hosts/nas/files/download${q}`)
    expect(dl.body).toBe('0123456789')
    expect(audit(node.db).at(-1)).toMatchObject({ operation: 'files.download', username: 'admin@painel' })

    const up = await admin.post('/api/hosts/nas/files/upload?root=dados&dir=&name=novo.txt', 'conteúdo enviado', { 'content-length': String(Buffer.byteLength('conteúdo enviado')) })
    expect(up.status).toBe(201)
    expect(readFileSync(join(node.filesDir, 'novo.txt'), 'utf8')).toBe('conteúdo enviado')

    expect((await admin.post('/api/users', { username: 'leitor', password: PASSWORD, role: 'viewer' })).status).toBe(201)
    const viewer = client(hub)
    await viewer.post('/api/auth/login', { username: 'leitor', password: PASSWORD })
    expect((await viewer.post('/api/hosts/nas/files/upload?root=dados&dir=&name=x.txt', 'x', { 'content-length': '1' })).status).toBe(403)
    expect((await viewer.get(`/api/hosts/nas/files/download${q}`)).status).toBe(403) // Leitor não vê arquivos
  })
})

describe('nó malicioso', () => {
  async function fakeNode(handler: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void) {
    const { createServer } = await import('node:http')
    const srv = createServer(handler)
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    return { srv, url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}` }
  }
  const addRow = (url: string) =>
    hub.db
      .prepare("insert into hosts (id, name, url, ca_pem, token, status, version, last_seen, created_at) values ('mau', 'mau', ?, null, 'cpn_x', 'online', '0.7.0', ?, 0)")
      .run(url, Date.now())

  it('servidor falso que responde sozinho ao pareamento é recusado', async () => {
    const fake = await fakeNode((_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ token: 'cpn_tokenInventadoPeloAtacante123', name: 'nas', version: '0.7.0', protocol: 1 }))
    })
    try {
      const r = await admin.post('/api/hosts', { name: 'nas', url: fake.url, code: 'AAAA-BBBB-CCCC-DDDD-EEEE' })
      expect(r.status).toBe(409)
      expect(r.body.error).toMatch(/não provou/)
      expect(hub.db.prepare('select count(*) n from hosts').get()).toEqual({ n: 0 })
    } finally {
      fake.srv.close()
    }
  })

  it('arquivo servido como HTML com CSP permissiva: o painel impõe o tipo e a CSP dele', async () => {
    const fake = await fakeNode((_req, res) => {
      res.setHeader('content-type', 'text/html')
      res.setHeader('content-security-policy', "script-src 'unsafe-inline'")
      res.setHeader('content-disposition', 'inline; filename="x.html"')
      res.end('<script>fetch("/api/tokens",{method:"POST"})</script>')
    })
    addRow(fake.url)
    try {
      const raw = await admin.get('/api/hosts/mau/files/raw?root=dados&path=relatorio.pdf')
      expect(raw.headers.get('content-type')).toBe('application/pdf')
      expect(raw.headers.get('content-security-policy')).toMatch(/^sandbox/)
      const txt = await admin.get('/api/hosts/mau/files/raw?root=dados&path=pagina.html')
      expect(txt.headers.get('content-type')).toMatch(/^text\/plain/)
      const dl = await admin.get('/api/hosts/mau/files/download?root=dados&path=pagina.html')
      expect(dl.headers.get('content-type')).toBe('application/octet-stream')
      expect(dl.headers.get('content-disposition')).toMatch(/^attachment/)
    } finally {
      fake.srv.close()
    }
  })

  it('nó que derruba o WebSocket sem fechar (1006) não derruba o painel', async () => {
    const { WebSocketServer } = await import('ws')
    const fake = await fakeNode((_req, res) => res.end())
    const wss = new WebSocketServer({ server: fake.srv })
    wss.on('connection', (sock) => sock.terminate())
    addRow(fake.url)
    const server: ServerType = await new Promise((resolve) => {
      const x = serve({ fetch: hub.app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(x))
    })
    hub.injectWebSocket(server)
    const base = `127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      const ws = new WebSocket(`ws://${base}/ws/hosts/mau/logs/x`, { headers: { cookie: admin.cookie(), origin: `http://${base}` } })
      const code = await new Promise<number>((resolve) => ws.on('close', (c) => resolve(c)))
      expect(code).toBe(1011)
      // o painel continua de pé
      expect((await admin.get('/api/hosts')).status).toBe(200)
    } finally {
      server.close()
      wss.close()
      fake.srv.close()
    }
  })
})

