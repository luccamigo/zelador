import { CSRF_HEADER, type AuditEvent, type Me } from '@capataz/shared'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createApp, type SetupState } from '../src/api/app.js'
import { loadConfig } from '../src/config.js'
import { openDb, type Db } from '../src/db.js'
import { FakeHost } from './fake-host.js'

const PASSWORD = 'senha-de-teste-longa'

function setupApp() {
  const db = openDb(':memory:')
  const host = new FakeHost()
  const setup: SetupState = { code: 'ABCD-1234-EF56' }
  const config = { ...loadConfig({}), dataDir: '/tmp/capataz-test' }
  const metrics = { snapshot: () => ({ intervalMs: 10_000, samples: [] }) }
  const { app } = createApp({ db, host, stacks: null, apps: null, config, metrics, setup })
  return { app, db, host, setup }
}

type Ctx = ReturnType<typeof setupApp>

/** Cliente que guarda o cookie de sessão, como o navegador. */
function client(ctx: Ctx) {
  let cookie = ''
  const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await ctx.app.request(path, {
      method,
      headers: {
        'content-type': 'application/json',
        host: 'painel.local',
        ...(method === 'GET' ? {} : { [CSRF_HEADER]: '1' }),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const setCookie = res.headers.get('set-cookie')
    if (setCookie) cookie = setCookie.split(';')[0]!
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers }
  }
  return {
    get: (path: string, headers?: Record<string, string>) => request('GET', path, undefined, headers),
    post: (path: string, body?: unknown, headers?: Record<string, string>) => request('POST', path, body, headers),
    patch: (path: string, body?: unknown) => request('PATCH', path, body),
    del: (path: string) => request('DELETE', path),
  }
}

async function withAdmin(ctx: Ctx) {
  const admin = client(ctx)
  const res = await admin.post('/api/setup', { code: ctx.setup.code, username: 'admin', password: PASSWORD })
  expect(res.status).toBe(200)
  return admin
}

async function withUser(ctx: Ctx, admin: ReturnType<typeof client>, username: string, role: string) {
  expect((await admin.post('/api/users', { username, password: PASSWORD, role })).status).toBe(201)
  const c = client(ctx)
  expect((await c.post('/api/auth/login', { username, password: PASSWORD })).status).toBe(200)
  return c
}

function auditRows(db: Db): Pick<AuditEvent, 'operation' | 'decision' | 'username' | 'target'>[] {
  return db.prepare('select operation, decision, username, target from audit_events order by id').all() as never
}

let ctx: Ctx
beforeEach(() => {
  ctx = setupApp()
})

describe('primeiro acesso', () => {
  it('exige o código do log e só funciona uma vez', async () => {
    const c = client(ctx)
    expect((await c.get('/api/setup')).body).toEqual({ needed: true })
    const wrong = await c.post('/api/setup', { code: 'errado', username: 'admin', password: PASSWORD })
    expect(wrong).toMatchObject({ status: 403, body: { code: 'forbidden' } })

    const ok = await c.post('/api/setup', { code: 'ABCD-1234-EF56', username: 'admin', password: PASSWORD })
    expect(ok.status).toBe(200)
    expect((ok.body as Me).permissions).toContain('users.manage')
    expect(ok.headers.get('set-cookie')).toMatch(/HttpOnly.*SameSite=Strict|SameSite=Strict.*HttpOnly/)

    expect((await c.get('/api/setup')).body).toEqual({ needed: false })
    const again = await client(ctx).post('/api/setup', { code: 'ABCD-1234-EF56', username: 'outro', password: PASSWORD })
    expect(again.status).toBe(409)
  })

  it('recusa senha curta', async () => {
    const res = await client(ctx).post('/api/setup', { code: ctx.setup.code, username: 'admin', password: 'curta' })
    expect(res).toMatchObject({ status: 400, body: { code: 'invalid_input' } })
  })
})

describe('autenticação e CSRF', () => {
  it('sem sessão: 401', async () => {
    expect((await client(ctx).post('/api/ops/containers.list', {})).status).toBe(401)
  })

  it('escrita sem o cabeçalho CSRF ou de outra origem: 403', async () => {
    const admin = await withAdmin(ctx)
    const noHeader = await ctx.app.request('/api/ops/containers.list', { method: 'POST', body: '{}' })
    expect(noHeader.status).toBe(403)
    const foreign = await admin.post('/api/ops/containers.list', {}, { origin: 'https://evil.example' })
    expect(foreign).toMatchObject({ status: 403, body: { code: 'csrf' } })
    const same = await admin.post('/api/ops/containers.list', {}, { origin: 'https://painel.local' })
    expect(same.status).toBe(200)
  })

  it('login errado não revela se o usuário existe e bloqueia na 6ª tentativa', async () => {
    await withAdmin(ctx)
    const c = client(ctx)
    const a = await c.post('/api/auth/login', { username: 'admin', password: 'errada' })
    const b = await c.post('/api/auth/login', { username: 'ninguem', password: 'errada' })
    expect(a.body).toEqual(b.body)
    for (let i = 0; i < 3; i++) await c.post('/api/auth/login', { username: 'admin', password: 'errada' })
    expect((await c.post('/api/auth/login', { username: 'admin', password: 'errada' })).status).toBe(401)
    expect((await c.post('/api/auth/login', { username: 'admin', password: PASSWORD })).status).toBe(429)
  })

  it('logout invalida a sessão', async () => {
    const admin = await withAdmin(ctx)
    expect((await admin.post('/api/auth/logout')).status).toBe(204)
    expect((await admin.get('/api/auth/me')).status).toBe(401)
  })
})

describe('operações', () => {
  it('Leitor lista mas não reinicia; a negação vai para a auditoria', async () => {
    const admin = await withAdmin(ctx)
    const viewer = await withUser(ctx, admin, 'leitor', 'viewer')
    expect((await viewer.post('/api/ops/containers.list', {})).body).toHaveLength(3)
    const res = await viewer.post('/api/ops/container.restart', { ref: 'jellyfin' })
    expect(res).toMatchObject({ status: 403, body: { code: 'forbidden' } })
    expect(ctx.host.calls).toEqual([])
    expect(auditRows(ctx.db).at(-1)).toEqual({
      operation: 'container.restart',
      decision: 'deny',
      username: 'leitor',
      target: 'jellyfin',
    })
  })

  it('Operador reinicia container comum, mas não para o protegido', async () => {
    const admin = await withAdmin(ctx)
    const op = await withUser(ctx, admin, 'operador', 'operator')
    expect((await op.post('/api/ops/container.restart', { ref: 'jellyfin' })).body).toEqual({ ok: true })
    expect((await op.post('/api/ops/container.stop', { ref: 'capataz' })).status).toBe(403)
    expect((await op.post('/api/ops/container.restart', { ref: 'capataz' })).status).toBe(403)
    expect((await admin.post('/api/ops/container.restart', { ref: 'capataz' })).status).toBe(200)
    expect((await admin.post('/api/ops/container.stop', { ref: 'capataz' })).status).toBe(403)
    expect(ctx.host.calls).toEqual(['restart:jellyfin', 'restart:capataz'])
  })

  it('operação desconhecida 404, entrada inválida 400, container inexistente 404', async () => {
    const admin = await withAdmin(ctx)
    expect((await admin.post('/api/ops/system.prune', {})).status).toBe(404)
    expect((await admin.post('/api/ops/container.logs', { ref: 'jellyfin', tail: 99999 })).status).toBe(400)
    expect((await admin.post('/api/ops/container.restart', { ref: 'nao-existe' })).status).toBe(404)
  })

  it('leitura pela UI não polui a auditoria; mudança sim', async () => {
    const admin = await withAdmin(ctx)
    const before = auditRows(ctx.db).length
    await admin.post('/api/ops/containers.list', {})
    expect(auditRows(ctx.db).length).toBe(before)
    await admin.post('/api/ops/container.start', { ref: 'parado' })
    expect(auditRows(ctx.db).at(-1)).toMatchObject({ operation: 'container.start', decision: 'allow' })
  })
})

describe('usuários e auditoria', () => {
  it('só Admin gerencia usuários; último Admin é protegido', async () => {
    const admin = await withAdmin(ctx)
    const op = await withUser(ctx, admin, 'operador', 'operator')
    expect((await op.get('/api/users')).status).toBe(403)
    const me = (await admin.get('/api/auth/me')).body as Me
    expect((await admin.patch(`/api/users/${me.id}`, { role: 'viewer' })).status).toBe(409)
    expect((await admin.del(`/api/users/${me.id}`)).status).toBe(409)
    expect((await admin.post('/api/users', { username: 'operador', password: PASSWORD, role: 'viewer' })).status).toBe(
      409,
    )
  })

  it('Admin vê toda a auditoria; Operador só a própria; Leitor nenhuma', async () => {
    const admin = await withAdmin(ctx)
    const op = await withUser(ctx, admin, 'operador', 'operator')
    const viewer = await withUser(ctx, admin, 'leitor', 'viewer')
    await op.post('/api/ops/container.restart', { ref: 'jellyfin' })
    const all = (await admin.get('/api/audit')).body as AuditEvent[]
    const own = (await op.get('/api/audit')).body as AuditEvent[]
    expect(all.some((e) => e.username === 'admin')).toBe(true)
    expect(own.length).toBeGreaterThan(0)
    expect(own.every((e) => e.username === 'operador')).toBe(true)
    expect((await viewer.get('/api/audit')).status).toBe(403)
  })

  it('a auditoria nunca guarda a senha', async () => {
    const admin = await withAdmin(ctx)
    await withUser(ctx, admin, 'operador', 'operator')
    const raw = JSON.stringify(ctx.db.prepare('select * from audit_events').all())
    expect(raw).not.toContain(PASSWORD)
  })
})

describe('UI estática', () => {
  it('rota do React recebe o index.html; arquivo estático inexistente é 404, não HTML', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'capataz-web-'))
    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root"></div>')
    writeFileSync(join(dir, 'assets', 'app-123.js'), 'console.log(1)')
    const config = { ...loadConfig({}), dataDir: dir, webDist: dir }
    const { app } = createApp({
      db: openDb(':memory:'),
      host: new FakeHost(),
      stacks: null,
      apps: null,
      config,
      metrics: { snapshot: () => ({ intervalMs: 10_000, samples: [] }) },
      setup: { code: null },
    })
    const page = await app.request('/containers/jellyfin')
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('id="root"')
    const js = await app.request('/assets/app-123.js')
    expect(js.headers.get('content-type')).toMatch(/javascript/)
    expect((await app.request('/assets/app-velho.js')).status).toBe(404)
    expect((await app.request('/favicon.ico')).status).toBe(404)
    expect((await app.request('/api/nao-existe')).status).toBe(404)
  })
})

describe('WebSockets', () => {
  // Sem cabeçalho Upgrade, uma rota autorizada cai no 404; uma negada responde antes, com 401/403.
  const terminal = (c: ReturnType<typeof client>, ref: string, origin = 'https://painel.local') =>
    c.get(`/ws/terminal/${ref}`, { origin }).then((r) => ({ status: r.status, error: r.body?.error as string }))

  it('terminal: autorização roda antes do upgrade', async () => {
    const admin = await withAdmin(ctx)
    const viewer = await withUser(ctx, admin, 'leitor', 'viewer')
    const op = await withUser(ctx, admin, 'operador', 'operator')

    expect((await terminal(client(ctx), 'jellyfin')).status).toBe(401)
    expect((await terminal(op, 'jellyfin', 'https://evil.example')).status).toBe(403)
    expect(await terminal(viewer, 'jellyfin')).toMatchObject({ status: 403, error: expect.stringContaining('Leitor') })
    expect(await terminal(admin, 'capataz')).toMatchObject({ status: 403, error: expect.stringContaining('protegido') })
    expect(await terminal(op, 'parado')).toMatchObject({ status: 403, error: expect.stringContaining('não está rodando') })
    expect((await terminal(op, 'jellyfin')).status).toBe(404)
    expect(auditRows(ctx.db).filter((e) => e.operation === 'terminal.open' && e.decision === 'deny')).toHaveLength(3)
  })
})

describe('ver confirmações', () => {
  it('quem pediu e quem pode aprovar veem; Leitor não vê; resultado aparece depois', async () => {
    const admin = await withAdmin(ctx)
    const viewer = await withUser(ctx, admin, 'leitor', 'viewer')
    const pending = await admin.post('/api/ops/container.remove', { ref: 'parado' })
    expect(pending.status).toBe(202)
    const { id, typeToConfirm } = pending.body.confirmation
    expect((await admin.get('/api/confirmations')).body.map((x: { id: string }) => x.id)).toEqual([id])
    expect((await viewer.get('/api/confirmations')).body).toEqual([])
    expect((await viewer.get(`/api/confirmations/${id}`)).status).toBe(404)
    expect((await admin.post(`/api/confirmations/${id}/approve`, { typed: typeToConfirm })).status).toBe(200)
    const done = await admin.get(`/api/confirmations/${id}`)
    expect(done.body).toMatchObject({ status: 'approved', requestedBy: 'admin', result: { ok: true } })
  })
})

describe('minha conta: senha e sessões', () => {
  it('trocar a própria senha exige a atual, derruba as outras sessões e mantém esta', async () => {
    const admin = await withAdmin(ctx)
    const outra = client(ctx)
    expect((await outra.post('/api/auth/login', { username: 'admin', password: PASSWORD })).status).toBe(200)

    expect((await admin.post('/api/auth/password', { current: 'errada', next: 'senha-nova-bem-longa' })).status).toBe(403)
    expect((await admin.post('/api/auth/password', { current: PASSWORD, next: 'senha-nova-bem-longa' })).status).toBe(204)
    expect((await admin.get('/api/auth/me')).status).toBe(200) // esta continua
    expect((await outra.get('/api/auth/me')).status).toBe(401) // a outra caiu
    expect((await client(ctx).post('/api/auth/login', { username: 'admin', password: PASSWORD })).status).toBe(401)
    expect((await client(ctx).post('/api/auth/login', { username: 'admin', password: 'senha-nova-bem-longa' })).status).toBe(200)
    expect(auditRows(ctx.db).map((r) => `${r.operation}:${r.decision}`)).toContain('auth.password:deny')
  })

  it('lista as sessões, marca a atual, encerra as outras; Operador não encerra sessão alheia', async () => {
    const admin = await withAdmin(ctx)
    const celular = client(ctx)
    await celular.post('/api/auth/login', { username: 'admin', password: PASSWORD }, { 'user-agent': 'Mozilla/5.0 (iPhone)' })
    const list = (await admin.get('/api/sessions')).body as { id: string; current: boolean; userAgent: string | null }[]
    expect(list).toHaveLength(2)
    expect(list.filter((s) => s.current)).toHaveLength(1)
    expect(list.find((s) => !s.current)?.userAgent).toContain('iPhone')

    const op = await withUser(ctx, admin, 'operador', 'operator')
    const adminSession = list.find((s) => s.current)!.id
    expect((await op.del(`/api/sessions/${adminSession}`)).status).toBe(404)
    expect((await op.get('/api/sessions?all=1')).body).toHaveLength(1) // sem users.manage, só as dele

    expect((await admin.post('/api/sessions/others/end')).body).toEqual({ ended: 1 })
    expect((await celular.get('/api/auth/me')).status).toBe(401)
    expect((await admin.get('/api/auth/me')).status).toBe(200)
    const all = (await admin.get('/api/sessions?all=1')).body as { username: string }[]
    expect(all.map((s) => s.username).sort()).toEqual(['admin', 'operador'])
  })
})

describe('confirmação de outra pessoa', () => {
  it('Leitor que sabe o id não cancela nem aprova; quem pediu cancela e fica na auditoria', async () => {
    const admin = await withAdmin(ctx)
    const viewer = await withUser(ctx, admin, 'leitor2', 'viewer')
    const { confirmation } = (await admin.post('/api/ops/container.remove', { ref: 'parado' })).body
    expect((await viewer.post(`/api/confirmations/${confirmation.id}/cancel`)).status).toBe(403)
    expect((await viewer.post(`/api/confirmations/${confirmation.id}/approve`, { typed: 'parado' })).status).toBe(403)
    expect((await admin.post(`/api/confirmations/${confirmation.id}/cancel`)).status).toBe(204)
    expect(auditRows(ctx.db).map((r) => `${r.operation}:${r.decision}`)).toEqual(expect.arrayContaining(['confirmation.cancel:deny', 'confirmation.cancel:allow']))
  })
})


describe('sessão e tokens depois de mudar a senha', () => {
  it('trocar a senha revoga os tokens do agente; sessão não passa de 7 dias', async () => {
    const admin = await withAdmin(ctx)
    const created = await admin.post('/api/tokens', { name: 'agente', roleCap: 'operator' })
    expect(created.status).toBe(201)
    const { resolveToken } = await import('../src/auth/tokens.js')
    expect(resolveToken(ctx.db, created.body.token)).not.toBeNull()
    expect((await admin.post('/api/auth/password', { current: PASSWORD, next: 'senha-nova-bem-longa' })).status).toBe(204)
    expect(resolveToken(ctx.db, created.body.token)).toBeNull()

    const { createSession, resolveSession } = await import('../src/auth/sessions.js')
    const t0 = Date.now()
    const tok = createSession(ctx.db, 1, null, t0)
    // renovando a cada hora, ainda cai depois de 7 dias
    let alive = true
    for (let h = 1; h <= 24 * 8 && alive; h++) alive = resolveSession(ctx.db, tok, t0 + h * 3_600_000) !== null
    expect(alive).toBe(false)
  })
})
