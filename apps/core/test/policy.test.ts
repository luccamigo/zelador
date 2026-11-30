import { OPS, type OpName, type Role } from '@capataz/shared'
import { describe, expect, it } from 'vitest'
import { decide, TERMINAL_OP, type Actor } from '../src/ops/policy.js'
import { effectiveRole } from '../src/rbac.js'

const actor = (role: Role, hostId = '*', roleCap?: Role): Actor => ({
  userId: 1,
  username: 'u',
  bindings: [{ hostId, role }],
  channel: 'ui',
  roleCap,
})
const op = (name: OpName) => ({ name, ...OPS[name] })
const normal = { name: 'jellyfin', protected: false, running: true }
const shielded = { name: 'capataz', protected: true, running: true }

describe('papéis', () => {
  it('pega o maior papel entre binding específico e *', () => {
    expect(effectiveRole([{ hostId: '*', role: 'viewer' }, { hostId: 'local', role: 'operator' }], 'local')).toBe(
      'operator',
    )
  })

  it('sem binding para o servidor = sem acesso', () => {
    expect(effectiveRole([{ hostId: 'outro', role: 'admin' }], 'local')).toBeNull()
    expect(decide(actor('admin', 'outro'), 'local', op('containers.list'), null)).toMatchObject({ allow: false })
  })

  it('teto do token rebaixa o papel', () => {
    expect(effectiveRole([{ hostId: '*', role: 'admin' }], 'local', 'viewer')).toBe('viewer')
  })
})

describe('política', () => {
  it.each<[Role, OpName, boolean]>([
    ['viewer', 'containers.list', true],
    ['viewer', 'container.logs', true],
    ['viewer', 'container.restart', false],
    ['operator', 'container.restart', true],
    ['operator', 'container.stop', true],
    ['admin', 'container.stop', true],
  ])('%s em %s → %s', (role, name, allowed) => {
    expect(decide(actor(role), 'local', op(name), normal).allow).toBe(allowed)
  })

  it('container protegido: ninguém para', () => {
    for (const role of ['viewer', 'operator', 'admin'] as const) {
      expect(decide(actor(role), 'local', op('container.stop'), shielded).allow).toBe(false)
    }
  })

  it('container protegido: só Admin reinicia', () => {
    expect(decide(actor('operator'), 'local', op('container.restart'), shielded).allow).toBe(false)
    expect(decide(actor('admin'), 'local', op('container.restart'), shielded).allow).toBe(true)
  })

  it('terminal: Leitor não abre; protegido não abre para ninguém', () => {
    expect(decide(actor('viewer'), 'local', TERMINAL_OP, normal).allow).toBe(false)
    expect(decide(actor('operator'), 'local', TERMINAL_OP, normal).allow).toBe(true)
    expect(decide(actor('admin'), 'local', TERMINAL_OP, shielded).allow).toBe(false)
  })

  it('destrutivo: só Admin passa na política (a confirmação vem depois, em execute)', () => {
    const destroy = { name: 'container.remove', title: 'Remover', risk: 'destructive' as const, permission: 'containers.control' as const }
    expect(decide(actor('operator'), 'local', destroy, normal)).toMatchObject({ allow: false })
    expect(decide(actor('admin'), 'local', destroy, normal)).toEqual({ allow: true })
    expect(decide(actor('admin'), 'local', destroy, shielded)).toMatchObject({ allow: false })
  })

  it('a negação explica o motivo', () => {
    const d = decide(actor('viewer'), 'local', op('container.restart'), normal)
    expect(d).toEqual({ allow: false, reason: 'o papel Leitor não permite: Reiniciar container' })
  })
})
