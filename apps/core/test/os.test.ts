import { ALL_HOSTS, type ConfirmationRequired, type Role } from '@capataz/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { AlertService } from '../src/alerts/service.js'
import { openDb } from '../src/db.js'
import { approveAndExecute, executeOp, type ExecDeps } from '../src/ops/execute.js'
import type { Actor } from '../src/ops/policy.js'
import { OsService, parsePackage, parseServices, parseStatus, STATUS_SCRIPT } from '../src/os/service.js'
import { FakeHost } from './fake-host.js'

const actor = (role: Role, channel: Actor['channel'] = 'ui'): Actor => ({ userId: role === 'admin' ? 1 : 2, username: role, bindings: [{ hostId: ALL_HOSTS, role }], channel })

let host: FakeHost
let deps: ExecDeps
beforeEach(() => {
  host = new FakeHost()
  const db = openDb(':memory:')
  deps = { db, host, stacks: null, apps: null, files: null, os: new OsService(host, db) }
})

const op = async (a: Actor, name: string, input: unknown) => executeOp(deps, a, name, input)
const done = async (a: Actor, name: string, input: unknown) => {
  const r = await op(a, name, input)
  if (r.status !== 'done') throw new Error(`pediu confirmação: ${r.confirmation.summary.join(' ')}`)
  return r.result as any
}
const confirmation = async (a: Actor, name: string, input: unknown) => {
  const r = (await op(a, name, input)) as ConfirmationRequired
  expect(r.status).toBe('confirmation_required')
  expect(r.confirmation.adminOnly).toBe(true)
  return r.confirmation
}

describe('leitura do sistema', () => {
  it('entende a saída real do apt e do systemd', () => {
    expect(parsePackage('apparmor/resolute-updates 5.0.2-0ubuntu1~26.04.1 amd64 [upgradable from: 5.0.0~beta1-0ubuntu7]')).toEqual({
      name: 'apparmor',
      repo: 'resolute-updates',
      version: '5.0.2-0ubuntu1~26.04.1',
      from: '5.0.0~beta1-0ubuntu7',
      security: false,
    })
    expect(parsePackage('Listing...')).toBeNull()
    const s = parseStatus(host.os.status.join('\n'), 1)
    expect(s).toMatchObject({ os: 'Ubuntu 26.04 LTS', hostname: 'lab-teste', uptimeSec: 5192, unattended: true, rebootRequired: false, securityCount: 1, busy: false })
    expect(s.listsUpdatedAt).toBe(1795417895000)
    const svc = parseServices(host.os.services.join('\n'))
    expect(svc.map((x) => x.unit)).toEqual(['apparmor.service', 'docker.service', 'getty@tty1.service', 'nfs-server.service', 'smbd.service', 'ssh.service'])
    expect(svc.find((x) => x.unit === 'smbd.service')).toMatchObject({ active: 'failed', enabled: 'enabled', critical: false, lifeline: false })
    expect(svc.find((x) => x.unit === 'nfs-server.service')).toMatchObject({ active: 'inactive', load: 'not-loaded', enabled: 'disabled' })
    expect(svc.find((x) => x.unit === 'getty@tty1.service')?.enabled).toBe('enabled')
    expect(svc.find((x) => x.unit === 'docker.service')).toMatchObject({ critical: true, lifeline: true })
  })

  it('roda no host (nsenter), com cache; Viewer lê o status mas não busca nem vê o journal', async () => {
    const s = await done(actor('viewer'), 'os.status', {})
    expect(s.packages).toHaveLength(3)
    await done(actor('viewer'), 'os.status', {})
    expect(host.os.calls.filter((c) => c[0] === 'os-status')).toHaveLength(1)
    await done(actor('viewer'), 'os.status', { refresh: true })
    expect(host.os.calls.filter((c) => c[0] === 'os-status')).toHaveLength(2)
    await expect(done(actor('operator'), 'os.check_updates', {})).rejects.toThrow(/não permite/)
    await expect(done(actor('operator'), 'service.logs', { unit: 'ssh.service' })).rejects.toThrow(/não permite/)
    const logs = await done(actor('admin'), 'service.logs', { unit: 'ssh.service', lines: 50 })
    expect(logs.lines).toEqual(['2026-11-25T18:59:18+00:00 lab sshd[1]: Accepted publickey for lucca'])
    expect(host.os.calls.at(-1)).toEqual(['svc-logs', 'ssh.service', '50'])
    await expect(done(actor('admin'), 'service.logs', { unit: 'ssh.service; reboot' })).rejects.toThrow(/inválid/)
  })

  it('a busca por apt rodando não acha o próprio script (falso "ocupado")', () => {
    const pattern = /pgrep -f '([^']+)'/.exec(STATUS_SCRIPT)![1]!
    expect(new RegExp(pattern).test(`/bin/sh -c ${STATUS_SCRIPT}`)).toBe(false)
    expect(new RegExp(pattern).test('/usr/bin/python3 /usr/bin/unattended-upgrade --download-only')).toBe(true)
    expect(new RegExp(pattern).test('/usr/bin/python3 /usr/share/unattended-upgrades/unattended-upgrade-shutdown --wait-for-signal')).toBe(false)
  })

  it('desligado sem CAPATAZ_HOST_ROOT', async () => {
    deps = { ...deps, os: null }
    await expect(done(actor('admin'), 'os.status', {})).rejects.toThrow(/desligado/)
  })
})

describe('atualização do sistema', () => {
  it('pede confirmação de Admin, avisa do Docker, roda fora do Docker e acompanha até o fim', async () => {
    await done(actor('admin'), 'os.check_updates', {})
    const c = await confirmation(actor('admin'), 'os.upgrade', {})
    expect(c.typeToConfirm).toBe('lab-teste')
    expect(c.summary.join(' ')).toMatch(/3 atualização.*1 de segurança/)
    expect(c.summary.join(' ')).toMatch(/Inclui o Docker \(docker-ce\)/)
    const job = (await approveAndExecute(deps, actor('admin'), c.id, c.typeToConfirm)) as any
    expect(job).toMatchObject({ state: 'running', startedBy: 'admin', kind: 'upgrade' })
    const start = host.os.calls.find((x) => x[0] === 'os-upgrade')!
    expect(start[1]).toMatch(/^capataz-upgrade-\d+\.service$/)
    expect(start[2]).toMatch(/--with-new-pkgs upgrade/)
    expect(start[2]).toMatch(/CAPATAZ-FIM/)
    // Enquanto roda, não começa outra nem reinicia.
    await expect(op(actor('admin'), 'os.upgrade', {})).rejects.toThrow(/em andamento/)
    expect((await done(actor('admin'), 'os.status', {})).job.state).toBe('running')
    host.os.jobActive = 'inactive'
    host.os.jobEnd = 'CAPATAZ-FIM 0'
    const log = await done(actor('viewer'), 'os.job_log', {})
    expect(log.job).toMatchObject({ state: 'ok', exitCode: 0 })
    expect(log.lines.at(-1)).toBe('CAPATAZ-FIM 0')
  })

  it('falha ou interrupção vira alerta', async () => {
    const c = await confirmation(actor('admin'), 'os.upgrade', {})
    await approveAndExecute(deps, actor('admin'), c.id, c.typeToConfirm)
    host.os.jobActive = 'inactive' // sem a marca de fim: o Docker/servidor caiu no meio
    expect((await deps.os!.job())?.state).toBe('interrupted')
    const alerts = new AlertService(deps.db, host, { snapshot: () => ({ intervalMs: 1, samples: [] }) }, null, {
      diskPercent: 90,
      memoryPercent: 90,
      publicUrl: null,
      os: deps.os,
    })
    const rules = (await alerts.conditions()).map((x) => `${x.rule}:${x.severity}`)
    expect(rules).toContain('os_upgrade_failed:warning')
    expect(rules).toContain('os_security_updates:info') // unattended ligado: só relatório
  })

  it('não começa com o apt ocupado', async () => {
    host.os.status.push('BUSY|1')
    const c = await confirmation(actor('admin'), 'os.upgrade', {})
    await expect(approveAndExecute(deps, actor('admin'), c.id, c.typeToConfirm)).rejects.toThrow(/apt já está rodando/)
  })

  it('reinício: destrutivo, só Admin, digitando o nome do servidor', async () => {
    await expect(op(actor('operator'), 'os.reboot', {})).rejects.toThrow(/não permite|só Admin/)
    const c = await confirmation(actor('admin'), 'os.reboot', {})
    expect(c.typeToConfirm).toBe('lab-teste')
    await expect(approveAndExecute(deps, actor('admin'), c.id, 'errado')).rejects.toThrow()
    const r = (await approveAndExecute(deps, actor('admin'), c.id, 'lab-teste')) as any
    expect(r.ok).toBe(true)
    expect(host.os.calls.at(-1)?.[0]).toBe('os-reboot')
  })
})

describe('serviços do systemd', () => {
  it('serviço comum: Admin age direto; o agente sempre pede um Admin', async () => {
    const r = await done(actor('admin'), 'service.action', { unit: 'smbd.service', action: 'restart' })
    expect(r).toEqual({ unit: 'smbd.service', active: 'active', enabled: 'enabled' })
    expect(host.os.calls.at(-1)).toEqual(['svc-action', 'smbd.service', 'restart', 'agora'])
    await confirmation(actor('admin', 'mcp'), 'service.action', { unit: 'smbd.service', action: 'stop' })
    await expect(done(actor('operator'), 'service.action', { unit: 'smbd.service', action: 'restart' })).rejects.toThrow(/não permite/)
  })

  it('serviço crítico pede confirmação; parar o que mantém o acesso é recusado', async () => {
    const c = await confirmation(actor('admin'), 'service.action', { unit: 'ssh.service', action: 'restart' })
    expect(c.typeToConfirm).toBe('ssh')
    await expect(done(actor('admin'), 'service.action', { unit: 'ssh.service', action: 'stop' })).rejects.toThrow(/acesso ao servidor/)
    await expect(done(actor('admin'), 'service.action', { unit: 'tailscaled.service', action: 'disable' })).rejects.toThrow(/acesso ao servidor/)
  })

  it('reiniciar o Docker é adiado (senão mata o auxiliar e o painel no meio)', async () => {
    const c = await confirmation(actor('admin'), 'service.action', { unit: 'docker.service', action: 'restart' })
    expect(c.summary.join(' ')).toMatch(/TODOS os apps/)
    const r = (await approveAndExecute(deps, actor('admin'), c.id, 'docker')) as any
    expect(r.active).toBe('reiniciando')
    expect(host.os.calls.at(-1)).toEqual(['svc-action', 'docker.service', 'restart', 'adiado'])
  })

  it('erro do systemctl volta explicado', async () => {
    host.os.failAction = 'Job for smbd.service failed because the control process exited with error code.'
    await expect(done(actor('admin'), 'service.action', { unit: 'smbd.service', action: 'start' })).rejects.toThrow(/systemctl start smbd.service falhou: Job for/)
  })
})
