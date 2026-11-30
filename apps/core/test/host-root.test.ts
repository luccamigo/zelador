import { ALL_HOSTS, type ConfirmationRequired, type Role } from '@capataz/shared'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { openDb } from '../src/db.js'
import { HostFs } from '../src/files/host.js'
import { approveAndExecute, executeOp, type ExecDeps } from '../src/ops/execute.js'
import type { Actor } from '../src/ops/policy.js'
import { FakeHost } from './fake-host.js'

const actor = (role: Role, channel: Actor['channel'] = 'ui'): Actor => ({ userId: role === 'admin' ? 1 : 2, username: role, bindings: [{ hostId: ALL_HOSTS, role }], channel })

let disk: string
let deps: ExecDeps
beforeEach(() => {
  disk = mkdtempSync(join(tmpdir(), 'capataz-disco-'))
  for (const d of ['etc/ssh', 'srv/dados', 'proc', 'root/.ssh']) mkdirSync(join(disk, d), { recursive: true })
  writeFileSync(join(disk, 'etc', 'hosts'), '127.0.0.1 localhost\n')
  writeFileSync(join(disk, 'srv', 'dados', 'notas.txt'), 'oi')
  const host = new FakeHost()
  host.hostRoot = disk
  deps = { db: openDb(':memory:'), host, stacks: null, apps: null, files: null, hostFs: new HostFs(host) }
})

const op = async (a: Actor, name: string, input: unknown) => executeOp(deps, a, name, input)
const done = async (a: Actor, name: string, input: unknown) => {
  const r = await op(a, name, input)
  if (r.status !== 'done') throw new Error(`pediu confirmação: ${r.confirmation.summary.join(' ')}`)
  return r.result as any
}
const confirmThen = async (a: Actor, name: string, input: unknown) => {
  const r = (await op(a, name, input)) as ConfirmationRequired
  expect(r.status).toBe('confirmation_required')
  expect(r.confirmation.adminOnly).toBe(true)
  return approveAndExecute(deps, a, r.confirmation.id, r.confirmation.typeToConfirm)
}

describe('raiz do servidor no explorador', () => {
  it('aparece só para Admin; Operador e o agente não veem nem acessam', async () => {
    expect((await done(actor('admin'), 'files.roots', {})).map((r: { id: string }) => r.id)).toEqual(['servidor'])
    expect(await done(actor('operator'), 'files.roots', {})).toEqual([])
    expect(await done(actor('admin', 'mcp'), 'files.roots', {})).toEqual([])
    await expect(done(actor('operator'), 'files.list', { root: 'servidor', path: '' })).rejects.toThrow(/só Admin/)
    await expect(done(actor('admin', 'mcp'), 'files.read', { root: 'servidor', path: 'etc/hosts' })).rejects.toThrow(/agente/)
  })

  it('Admin navega, lê e edita fora do sistema direto', async () => {
    const root = await done(actor('admin'), 'files.list', { root: 'servidor', path: '' })
    expect(root.entries.map((e: { name: string }) => e.name).sort()).toEqual(['etc', 'proc', 'root', 'srv'])
    const f = await done(actor('admin'), 'files.read', { root: 'servidor', path: 'etc/hosts' })
    expect(f).toMatchObject({ content: '127.0.0.1 localhost\n', binary: false })
    const nota = await done(actor('admin'), 'files.read', { root: 'servidor', path: 'srv/dados/notas.txt' })
    await done(actor('admin'), 'files.write', { root: 'servidor', path: 'srv/dados/notas.txt', content: 'novo', etag: nota.etag })
    expect(readFileSync(join(disk, 'srv', 'dados', 'notas.txt'), 'utf8')).toBe('novo')
    await expect(done(actor('admin'), 'files.write', { root: 'servidor', path: 'srv/dados/notas.txt', content: 'x', etag: nota.etag })).rejects.toThrow(/mudou/)
    await done(actor('admin'), 'files.mkdir', { root: 'servidor', path: 'srv/nova' })
    await done(actor('admin'), 'files.copy', { root: 'servidor', from: 'srv/dados/notas.txt', to: 'srv/nova/copia.txt' })
    expect(readFileSync(join(disk, 'srv', 'nova', 'copia.txt'), 'utf8')).toBe('novo')
  })

  it('pasta do sistema pede confirmação digitada de Admin; /proc nunca; apagar sempre confirma', async () => {
    await confirmThen(actor('admin'), 'files.write', { root: 'servidor', path: 'etc/hosts', content: '10.0.0.1 nas\n' })
    expect(readFileSync(join(disk, 'etc', 'hosts'), 'utf8')).toBe('10.0.0.1 nas\n')
    await confirmThen(actor('admin'), 'files.write', { root: 'servidor', path: 'root/.ssh/authorized_keys', content: 'ssh-ed25519 AAA\n' })
    await expect(done(actor('admin'), 'files.write', { root: 'servidor', path: 'proc/x', content: '1' })).rejects.toThrow(/kernel/)
    await expect(done(actor('admin'), 'files.trash', { root: 'servidor', paths: ['srv/dados'] })).rejects.toThrow(/pediu confirmação: APAGAR DE VEZ/)
    await confirmThen(actor('admin'), 'files.trash', { root: 'servidor', paths: ['srv/dados'] })
    expect(existsSync(join(disk, 'srv', 'dados'))).toBe(false)
  })
})

describe('raiz do servidor pelas rotas HTTP', () => {
  it('Admin baixa e envia; Operador não; envio direto em /etc é recusado', async () => {
    const { createApp } = await import('../src/api/app.js')
    const { loadConfig } = await import('../src/config.js')
    const { createUser } = await import('../src/auth/users.js')
    const { createSession } = await import('../src/auth/sessions.js')
    const { CSRF_HEADER } = await import('@capataz/shared')
    const adminUser = await createUser(deps.db, { username: 'chefe', password: 'senha-muito-longa', role: 'admin' })
    const opUser = await createUser(deps.db, { username: 'operador', password: 'senha-muito-longa', role: 'operator' })
    const { app } = createApp({
      db: deps.db,
      host: deps.host,
      stacks: null,
      apps: null,
      hostFs: deps.hostFs,
      config: { ...loadConfig({}), dataDir: disk },
      metrics: { snapshot: () => ({ intervalMs: 1, samples: [] }) },
      setup: { code: null },
    })
    const as = (uid: number) => {
      const cookie = `capataz_session=${createSession(deps.db, uid, null)}`
      return (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { cookie, host: 'p', ...(init.headers ?? {}) } })
    }
    const admin = as(adminUser.id)
    const operator = as(opUser.id)
    const dl = await admin('/api/files/download?root=servidor&path=etc/hosts')
    expect(dl.status).toBe(200)
    expect(await dl.text()).toBe('127.0.0.1 localhost\n')
    const raw = await admin('/api/files/raw?root=servidor&path=etc/hosts')
    expect(raw.headers.get('content-security-policy')).toMatch(/^sandbox/)
    expect((await operator('/api/files/download?root=servidor&path=etc/hosts')).status).toBe(403)

    const up = (path: string, body: string) =>
      admin(path, { method: 'POST', body, headers: { [CSRF_HEADER]: '1', 'content-length': String(Buffer.byteLength(body)) } })
    expect((await up('/api/files/upload?root=servidor&dir=srv/dados&name=enviado.txt', 'conteúdo')).status).toBe(201)
    expect(readFileSync(join(disk, 'srv', 'dados', 'enviado.txt'), 'utf8')).toBe('conteúdo')
    expect((await up('/api/files/upload?root=servidor&dir=srv/dados&name=enviado.txt', 'de novo')).status).toBe(409)
    expect((await up('/api/files/upload?root=servidor&dir=etc&name=cron', 'x')).status).toBe(403)
  })
})
