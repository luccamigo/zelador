import { ALL_HOSTS, type ConfirmationRequired, type Role } from '@capataz/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { createDiag } from '../src/bootstrap.js'
import { openDb } from '../src/db.js'
import { exposureOf } from '../src/diag/network.js'
import { parseStat } from '../src/diag/processes.js'
import { approveAndExecute, executeOp, type ExecDeps } from '../src/ops/execute.js'
import type { Actor } from '../src/ops/policy.js'
import { OsService } from '../src/os/service.js'
import { CAPATAZ_ID, FakeHost } from './fake-host.js'

const actor = (role: Role, channel: Actor['channel'] = 'ui'): Actor => ({ userId: role === 'admin' ? 1 : 2, username: role, bindings: [{ hostId: ALL_HOSTS, role }], channel })

let host: FakeHost
let deps: ExecDeps
let backup: { lastOk: number | null; lastError: number | null; lastWarning: number | null; maxAgeHours: number } | null
beforeEach(() => {
  host = new FakeHost()
  host.containers.set('capataz-core-1', { name: 'capataz-core-1', running: true, protected: true, stack: 'capataz', id: CAPATAZ_ID })
  const db = openDb(':memory:')
  const os = new OsService(host, db)
  backup = null
  deps = { db, host, stacks: null, apps: null, files: null, os, diag: createDiag(host, db, os, () => backup) }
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

describe('processos', () => {
  it('lê o /proc: nome com espaço, CPU do último segundo, dono e protegidos', async () => {
    expect(parseStat('1500 (Web (Content)) S 1 1 1 0 -1 0 0 0 0 0 100 5 0 0 20 0 1 0 700 0 1000')).toMatchObject({ pid: 1500, name: 'Web (Content)', ticks: 105, start: 700, rssPages: 1000 })
    const r = await done(actor('admin'), 'procs.list', {})
    expect(r).toMatchObject({ cpus: 4, total: 9 })
    const [top] = r.processes
    expect(top).toMatchObject({ pid: 2000, name: 'jellyfin', cpu: 150, user: 'lucca', owner: { kind: 'container', name: 'jellyfin' }, protected: false })
    const by = (pid: number) => r.processes.find((p: { pid: number }) => p.pid === pid)
    expect(by(3000)).toMatchObject({ cpu: 90, owner: { kind: 'service', name: 'stress.service' }, protected: false })
    expect(by(800)).toMatchObject({ owner: { kind: 'service', name: 'ssh.service' }, protected: true })
    expect(by(2100)).toMatchObject({ owner: { kind: 'container', name: 'capataz-core-1' }, protected: true })
    expect(by(50)).toMatchObject({ owner: { kind: 'kernel' }, protected: true })
    expect(by(1500)?.name).toBe('Web Content')
    expect(by(2000)?.args).toContain('--datadir /config')
  })

  it('Viewer vê a lista sem a linha de comando (pode ter senha); só Admin encerra', async () => {
    const r = await done(actor('viewer'), 'procs.list', {})
    expect(r.processes.every((p: { args: string | null }) => p.args === null)).toBe(true)
    await expect(op(actor('operator'), 'proc.kill', { pid: 3000, start: 12000, signal: 'TERM' })).rejects.toThrow(/não permite|só Admin/)
  })

  it('encerrar pede o nome digitado, confere que é o mesmo processo e recusa os que mantêm o servidor no ar', async () => {
    await expect(op(actor('admin'), 'proc.kill', { pid: 800, start: 500, signal: 'TERM' })).rejects.toThrow(/sshd.*não é permitido/)
    await expect(op(actor('admin'), 'proc.kill', { pid: 2100, start: 9100, signal: 'KILL' })).rejects.toThrow(/não é permitido/)
    await expect(op(actor('admin'), 'proc.kill', { pid: 3000, start: 1, signal: 'TERM' })).rejects.toThrow(/já terminou|outro programa/)
    const c = await confirmation(actor('admin'), 'proc.kill', { pid: 3000, start: 12000, signal: 'TERM' })
    expect(c.typeToConfirm).toBe('stress')
    expect(c.summary.join(' ')).toMatch(/stress.*stress\.service.*systemd sobe de novo/s)
    expect(await approveAndExecute(deps, actor('admin'), c.id, 'stress')).toEqual({ pid: 3000, gone: true })
    expect(host.diag.signals).toEqual(['TERM:3000'])
    await expect(op(actor('admin'), 'proc.kill', { pid: 3000, start: 12000, signal: 'TERM' })).rejects.toThrow(/já terminou/)
  })
})

describe('rede', () => {
  it('classifica a exposição de cada porta e avisa o que está aberto demais', async () => {
    expect([exposureOf('0.0.0.0'), exposureOf('*'), exposureOf('[::]'), exposureOf('127.0.0.53%lo'), exposureOf('100.64.0.10'), exposureOf('192.168.1.50')]).toEqual([
      'all', 'all', 'all', 'local', 'tailscale', 'lan',
    ])
    const r = await done(actor('viewer'), 'net.status', {})
    const at = (port: number) => r.listeners.find((l: { port: number }) => l.port === port)
    expect(at(8096)).toMatchObject({ exposure: 'all', process: 'docker-proxy', container: 'jellyfin' })
    expect(at(8096).warning).toBeNull()
    expect(at(8080).warning).toMatch(/Cloudflare/)
    expect(at(9443)).toMatchObject({ exposure: 'tailscale', warning: null })
    expect(at(5432)).toMatchObject({ exposure: 'local', warning: null })
    expect(at(41641)).toMatchObject({ process: 'tailscaled', warning: null })
    expect(at(445)).toMatchObject({ exposure: 'lan', process: 'smbd' })
    expect(r.listeners[0].exposure).toBe('all') // mais expostas primeiro
    expect(r.listeners.filter((l: { port: number }) => l.port === 8096)).toHaveLength(1)
    expect(r.firewall).toEqual({ tool: 'ufw', active: true, rules: ['22/tcp                     ALLOW       Anywhere'] })
    expect(r.tailscale).toMatchObject({ running: true, hostname: 'lab-teste', peersOnline: 1, peersTotal: 2 })
    expect(r.tailscale.peers[0]).toMatchObject({ name: 'mac', online: true, lastSeen: null })
    expect(r.interfaces.map((i: { name: string }) => i.name)).toEqual(['lo', 'enp2s0', 'tailscale0'])
    expect(r.defaultRoute).toMatch(/192\.168\.15\.1/)
  })

  it('testes de conexão: só Admin, alvo vai como argumento e nunca como opção', async () => {
    await expect(op(actor('viewer'), 'net.test', { kind: 'ping', target: '1.1.1.1' })).rejects.toThrow(/não permite/)
    expect(await done(actor('admin'), 'net.test', { kind: 'ping', target: '1.1.1.1' })).toMatchObject({ ok: true, ms: 12.5 })
    expect(await done(actor('admin'), 'net.test', { kind: 'ping', target: 'falha.invalid' })).toMatchObject({ ok: false })
    expect(await done(actor('admin'), 'net.test', { kind: 'http', target: 'example.com' })).toMatchObject({ ok: true, summary: expect.stringMatching(/200/) })
    expect(host.diag.tests.at(-1)).toEqual(['http', 'https://example.com', ''])
    expect(await done(actor('admin'), 'net.test', { kind: 'dns', target: 'https://example.com/x' })).toMatchObject({ ok: true })
    expect(host.diag.tests.at(-1)?.[1]).toBe('example.com')
    for (const target of ['-oProxyCommand=x', 'a;reboot', '$(id)', 'a b']) {
      await expect(op(actor('admin'), 'net.test', { kind: 'ping', target })).rejects.toThrow(/inválid/)
    }
    await expect(op(actor('admin'), 'net.test', { kind: 'tcp', target: 'example.com' })).rejects.toThrow(/porta/)
    expect(await done(actor('admin'), 'net.test', { kind: 'tcp', target: 'example.com', port: 443 })).toMatchObject({ ok: true, ms: 12 })
  })
})

describe('diagnóstico', () => {
  it('aponta o que está errado, mais grave primeiro, com o caminho e a correção segura', async () => {
    host.containers.get('jellyfin')!.health = 'unhealthy'
    const r = await done(actor('viewer'), 'diag.run', {})
    const by = (id: string) => r.checks.find((c: { id: string }) => c.id === id)
    expect(r.checks[0].status).toBe('crit')
    expect(by('disco:/')).toMatchObject({ status: 'crit', link: '/servidor?tab=espaco', fix: { op: 'os.cleanup', input: { kind: 'journal' } } })
    expect(by('disco:/srv/storage').status).toBe('ok')
    expect(by('containers')).toMatchObject({ status: 'crit', fix: { op: 'container.restart', input: { ref: 'jellyfin' } } })
    expect(by('servicos')).toMatchObject({ status: 'warn', fix: { op: 'service.action', input: { unit: 'smbd.service', action: 'restart' } } })
    expect(by('oom')).toMatchObject({ status: 'warn', detail: 'jellyfin' })
    expect(by('smart:sda').status).toBe('ok')
    expect(by('backup').status).toBe('unknown')
    for (const id of ['memoria', 'cpu', 'dns', 'internet', 'tailscale', 'relogio', 'kernel-disco']) expect(by(id).status, id).toBe('ok')
    expect(r.summary.crit).toBeGreaterThanOrEqual(2)
  })

  it('backup atrasado ou falho aparece', async () => {
    backup = { lastOk: Date.now() - 60 * 3_600_000, lastError: null, lastWarning: null, maxAgeHours: 26 }
    let r = await done(actor('admin'), 'diag.run', {})
    expect(r.checks.find((c: { id: string }) => c.id === 'backup')).toMatchObject({ status: 'warn', detail: 'último backup bom há 60 h' })
    backup = { lastOk: Date.now() - 30 * 3_600_000, lastError: Date.now() - 3_600_000, lastWarning: null, maxAgeHours: 26 }
    r = await done(actor('admin'), 'diag.run', {})
    expect(r.checks.find((c: { id: string }) => c.id === 'backup').status).toBe('crit')
  })

  it('limpar o journal: confirmação de Admin com o tamanho, depois diz quanto liberou', async () => {
    const c = await confirmation(actor('admin'), 'os.cleanup', { kind: 'journal' })
    expect(c.summary.join(' ')).toMatch(/500 MB.*2\.1G/)
    expect(await approveAndExecute(deps, actor('admin'), c.id, 'limpar')).toEqual({ kind: 'journal', freedBytes: Math.round(1.6 * 1024 ** 3) })
    expect(host.diag.cleanups).toEqual(['journal'])
  })
})

describe('linha do tempo', () => {
  it('junta servidor, Docker, alertas e ações do painel, do mais novo para o mais velho', async () => {
    const now = Date.now()
    host.dockerEventList.push(
      { time: now - 5 * 3_600_000, action: 'die', name: 'jellyfin', exitCode: '137' },
      { time: now - 5 * 3_600_000, action: 'die', name: 'capataz-tarefa-1a2b', exitCode: '1' },
      { time: now - 4 * 3_600_000, action: 'health_status: unhealthy', name: 'jellyfin', exitCode: null },
      { time: now - 100 * 3_600_000, action: 'die', name: 'velho', exitCode: '1' },
    )
    await done(actor('admin'), 'container.restart', { ref: 'jellyfin' })
    const r = await done(actor('admin'), 'timeline.list', { hours: 72 })
    expect(r.sources.every((s: { ok: boolean }) => s.ok)).toBe(true)
    const titles = r.events.map((e: { title: string }) => e.title)
    expect(titles).toContain('Servidor ligou')
    const crash = r.events.find((e: { kind: string; severity: string }) => e.kind === 'shutdown' && e.severity === 'crit')
    expect(crash.title).toBe('Servidor parou de repente')
    expect(r.events.find((e: { kind: string; detail: string | null }) => e.kind === 'boot' && e.detail)?.detail).toMatch(/desligado por 24 h/)
    expect(titles).toContain('Falta de memória: o kernel matou jellyfin')
    expect(titles).toContain('smbd.service falhou')
    expect(titles.some((t: string) => /docker-abcdef/.test(t))).toBe(false)
    expect(r.events.find((e: { kind: string }) => e.kind === 'update')).toMatchObject({ detail: '101 atualizado(s), 3 instalado(s)' })
    expect(r.events.find((e: { title: string }) => e.title === 'jellyfin parou com erro').detail).toMatch(/137.*memória/)
    expect(titles).toContain('jellyfin ficou com falha (unhealthy)')
    expect(titles.some((t: string) => /capataz-tarefa|velho/.test(t))).toBe(false)
    expect(r.events.some((e: { kind: string; detail: string | null }) => e.kind === 'action' && /por admin/.test(e.detail ?? ''))).toBe(true)
    expect(r.events.map((e: { ts: number }) => e.ts)).toEqual([...r.events.map((e: { ts: number }) => e.ts)].sort((a, b) => b - a))
  })

  it('Viewer vê a linha do tempo sem as ações de outros usuários', async () => {
    await done(actor('admin'), 'container.restart', { ref: 'jellyfin' })
    const r = await done(actor('viewer'), 'timeline.list', { hours: 24 })
    expect(r.events.some((e: { kind: string }) => e.kind === 'action')).toBe(false)
    expect(r.sources.map((s: { name: string }) => s.name)).not.toContain('painel')
  })

  it('desligado sem CAPATAZ_HOST_ROOT', async () => {
    deps = { ...deps, diag: null }
    await expect(op(actor('admin'), 'diag.run', {})).rejects.toThrow(/desligad/)
  })
})
