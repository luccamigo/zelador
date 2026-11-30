import { describe, expect, it } from 'vitest'
import { hashPassword, verifyPassword } from '../src/auth/password.js'
import { LoginRateLimiter } from '../src/auth/rate-limit.js'
import { createSession, resolveSession, SESSION_MS } from '../src/auth/sessions.js'
import { createUser, deleteUser, updateUser } from '../src/auth/users.js'
import { openDb } from '../src/db.js'
import { redact, redactValue } from '../src/redact.js'

describe('senha', () => {
  it('aceita a certa, recusa a errada, e o hash não contém a senha', async () => {
    const hash = await hashPassword('correta-cavalo-bateria')
    expect(hash).toMatch(/^scrypt\$/)
    expect(hash).not.toContain('correta')
    expect(await verifyPassword('correta-cavalo-bateria', hash)).toBe(true)
    expect(await verifyPassword('errada', hash)).toBe(false)
    expect(await verifyPassword('x', 'lixo')).toBe(false)
  })
})

describe('sessão', () => {
  it('guarda só o hash, expira e renova', async () => {
    const db = openDb(':memory:')
    const user = await createUser(db, { username: 'lucca', password: 'senha-muito-longa', role: 'admin' }, 0)
    const t0 = 1_000_000
    const token = createSession(db, user.id, null, t0)
    const stored = db.prepare('select id_hash from sessions').get() as { id_hash: string }
    expect(stored.id_hash).not.toBe(token)

    expect(resolveSession(db, token, t0 + 1000)).toEqual({ userId: user.id, renewed: false })
    // Depois de 2 h de uso, a validade é empurrada para 12 h a partir de agora.
    expect(resolveSession(db, token, t0 + 2 * 3600_000)?.renewed).toBe(true)
    // Sem uso depois da renovação, expira 12 h depois dela (e não 12 h depois do login).
    expect(resolveSession(db, token, t0 + 2 * 3600_000 + SESSION_MS + 1)).toBeNull()
    const idle = createSession(db, user.id, null, t0)
    expect(resolveSession(db, idle, t0 + SESSION_MS + 1)).toBeNull()
    expect(resolveSession(db, 'token-inventado', t0)).toBeNull()
  })
})

describe('usuários', () => {
  it('não deixa ficar sem Admin nem remover a si mesmo', async () => {
    const db = openDb(':memory:')
    const admin = await createUser(db, { username: 'admin', password: 'senha-muito-longa', role: 'admin' })
    const op = await createUser(db, { username: 'op', password: 'senha-muito-longa', role: 'operator' })
    await expect(updateUser(db, admin.id, { role: 'viewer' })).rejects.toThrow('último Admin')
    expect(() => deleteUser(db, admin.id, op.id)).toThrow('último Admin')
    expect(() => deleteUser(db, admin.id, admin.id)).toThrow('próprio usuário')
    await expect(createUser(db, { username: 'op', password: 'senha-muito-longa', role: 'viewer' })).rejects.toThrow(
      'já existe',
    )
    await updateUser(db, op.id, { role: 'admin' })
    await updateUser(db, admin.id, { role: 'viewer' }) // agora existe outro Admin
  })

  it('trocar papel derruba as sessões do usuário', async () => {
    const db = openDb(':memory:')
    await createUser(db, { username: 'admin', password: 'senha-muito-longa', role: 'admin' })
    const op = await createUser(db, { username: 'op', password: 'senha-muito-longa', role: 'operator' })
    const token = createSession(db, op.id, null)
    await updateUser(db, op.id, { role: 'viewer' })
    expect(resolveSession(db, token)).toBeNull()
  })
})

describe('limite de login', () => {
  it('bloqueia na 5ª falha e libera depois da janela', () => {
    const l = new LoginRateLimiter(5, 1000)
    for (let i = 0; i < 5; i++) l.fail('ip|u', 0)
    expect(l.isBlocked('ip|u', 10)).toBe(true)
    expect(l.isBlocked('ip|outro', 10)).toBe(false)
    expect(l.isBlocked('ip|u', 2000)).toBe(false)
  })
})

describe('redação', () => {
  it('mascara segredos em texto e em chaves de objetos', () => {
    expect(redact('url postgres://app:s3nha@db/x password=hunter2')).toBe(
      'url postgres://«redacted»@db/x password=«redacted»',
    )
    expect(redactValue({ ref: 'x', password: 'abc', nested: { apiKey: 'k' } })).toEqual({
      ref: 'x',
      password: '«redacted»',
      nested: { apiKey: '«redacted»' },
    })
  })
})
