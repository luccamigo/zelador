import { serve, type ServerType } from '@hono/node-server'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { createApp } from '../src/api/app.js'
import { createSession } from '../src/auth/sessions.js'
import { createUser } from '../src/auth/users.js'
import { loadConfig } from '../src/config.js'
import { openDb } from '../src/db.js'
import { FakeHost } from './fake-host.js'

let server: ServerType | undefined
afterEach(() => server?.close())

async function setup(hostRoot = true) {
  const db = openDb(':memory:')
  const host = new FakeHost()
  const { app, injectWebSocket } = createApp({
    db,
    host,
    stacks: null,
    apps: null,
    config: { ...loadConfig({}), dataDir: '/tmp/capataz-test-hostterm', hostRoot },
    metrics: { snapshot: () => ({ intervalMs: 1, samples: [] }) },
    setup: { code: null },
  })
  server = await new Promise<ServerType>((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s))
  })
  injectWebSocket(server)
  const base = `127.0.0.1:${(server.address() as AddressInfo).port}`
  const admin = await createUser(db, { username: 'chefe', password: 'senha-muito-longa', role: 'admin' })
  const op = await createUser(db, { username: 'operador', password: 'senha-muito-longa', role: 'operator' })
  const open = (uid: number) =>
    new WebSocket(`ws://${base}/ws/host-terminal/servidor?cols=100&rows=30`, {
      headers: { cookie: `capataz_session=${createSession(db, uid, null)}`, origin: `http://${base}` },
    })
  return { db, host, open, admin, op }
}

const statusOf = (ws: WebSocket) => new Promise<number>((resolve) => ws.on('unexpected-response', (_q, r) => resolve(r.statusCode ?? 0)))

describe('terminal do servidor', () => {
  it('Admin abre, digita e recebe; fica gravado; fechar mata o auxiliar', async () => {
    const { db, host, open, admin } = await setup()
    const ws = open(admin.id)
    const got: string[] = []
    await new Promise<void>((resolve, reject) => {
      ws.on('message', (d) => {
        got.push(String(d))
        if (got.length === 1) ws.send(JSON.stringify({ type: 'input', data: 'uptime\n' }))
        if (got.join('').includes('uptime')) resolve()
      })
      ws.on('error', reject)
    })
    expect(got[0]).toMatch(/TERMINAL ROOT DO SERVIDOR/)
    expect(host.hostShellsOpen).toBe(1)
    ws.close()
    await new Promise((r) => setTimeout(r, 100))
    expect(host.hostShellsOpen).toBe(0)
    const row = db.prepare("select container, ended_at from terminal_sessions").get() as { container: string; ended_at: number | null }
    expect(row.container).toBe('(servidor)')
    expect(row.ended_at).not.toBeNull()
    const ops = (db.prepare('select operation, decision from audit_events order by id').all() as { operation: string; decision: string }[]).map((r) => `${r.operation}:${r.decision}`)
    expect(ops).toEqual(expect.arrayContaining(['host.terminal:allow', 'host.terminal.close:allow']))
  })

  it('Operador é recusado antes de abrir; desligado, ninguém abre', async () => {
    const a = await setup()
    expect(await statusOf(a.open(a.op.id))).toBe(403)
    expect(a.host.hostShellsOpen).toBe(0)
    server?.close()
    const b = await setup(false)
    expect(await statusOf(b.open(b.admin.id))).toBe(409)
  })
})
