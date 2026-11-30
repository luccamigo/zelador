import { ALL_HOSTS, type ConfirmationRequired, type Role } from '@capataz/shared'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { openDb } from '../src/db.js'
import { approveAndExecute, executeOp, type ExecDeps } from '../src/ops/execute.js'
import type { Actor } from '../src/ops/policy.js'
import { analyzeCompose } from '../src/stacks/analyze.js'
import { run } from '../src/stacks/run.js'
import { StackService } from '../src/stacks/service.js'
import { SnapshotService } from '../src/snapshots/service.js'
import { AlertService } from '../src/alerts/service.js'
import { AutoUpdater, localParts } from '../src/updates/auto.js'
import { DiskService } from '../src/disk/service.js'
import { RouteService } from '../src/routes/service.js'
import { redactCompose } from '../src/redact.js'
import { FakeHost } from './fake-host.js'

const FAKE_COMPOSE = fileURLToPath(new URL('./fake-compose.mjs', import.meta.url))

const JELLYFIN = `services:
  app:
    image: jellyfin/jellyfin:latest
    ports:
      - "8096:8096"
    volumes:
      - ./config:/config
`

const actor = (role: Role, channel: Actor['channel'] = 'ui'): Actor => ({
  userId: role === 'admin' ? 1 : 2,
  username: role,
  bindings: [{ hostId: ALL_HOSTS, role }],
  channel,
})

let root: string
let log: string
let host: FakeHost
let deps: ExecDeps

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'capataz-stacks-'))
  log = join(root, '..', `${root.split('/').at(-1)}.log`)
  process.env.FAKE_COMPOSE_LOG = log
  writeFileSync(log, '')
  mkdirSync(join(root, 'jellyfin'))
  writeFileSync(join(root, 'jellyfin', 'docker-compose.yml'), JELLYFIN)
  host = new FakeHost()
  host.projects.push(
    {
      project: 'jellyfin',
      configFiles: [join(root, 'jellyfin', 'docker-compose.yml')],
      workingDir: join(root, 'jellyfin'),
      protected: false,
      running: 1,
      total: 1,
      services: ['app'],
    },
    {
      project: 'homeassistant-stack',
      configFiles: ['/opt/homeassistant-stack/compose.yaml'],
      workingDir: '/opt/homeassistant-stack',
      protected: false,
      running: 4,
      total: 4,
      services: ['homeassistant'],
    },
    {
      project: 'capataz',
      configFiles: ['/home/usuario/capataz/deploy/compose.yaml'],
      workingDir: '/home/usuario/capataz/deploy',
      protected: true,
      running: 3,
      total: 3,
      services: ['core'],
    },
  )
  host.images.set('jellyfin', [{ service: 'app', ref: 'jellyfin/jellyfin:latest', id: 'sha256:aaa111' }])
  deps = { db: openDb(':memory:'), host, stacks: new StackService(root, host, FAKE_COMPOSE), apps: null }
})

const op = async (a: Actor, name: string, input: unknown) => executeOp(deps, a, name, input)
const done = async (a: Actor, name: string, input: unknown) => {
  const r = await op(a, name, input)
  if (r.status !== 'done') throw new Error(`esperava execução direta, veio confirmação: ${JSON.stringify(r)}`)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return r.result as any
}
const confirmThen = async (a: Actor, name: string, input: unknown) => {
  const r = (await op(a, name, input)) as ConfirmationRequired
  expect(r.status).toBe('confirmation_required')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return approveAndExecute(deps, a, r.confirmation.id, r.confirmation.typeToConfirm) as Promise<any>
}
const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
const gitLog = async () => (await run('git', ['log', '--format=%an|%s'], { cwd: root })).stdout.trim().split('\n')

describe('importação', () => {
  it('lista candidatos: in-place na raiz, cópia de fora, e ignora o que é protegido', async () => {
    const cands = await done(actor('viewer'), 'stacks.import_candidates', {})
    expect(cands).toMatchObject([
      { project: 'jellyfin', kind: 'in-place', targetDir: join(root, 'jellyfin') },
      { project: 'homeassistant-stack', kind: 'copy', targetDir: join(root, 'homeassistant-stack') },
    ])
    expect((cands as { project: string }[]).map((c) => c.project)).not.toContain('capataz')
  })

  it('importar exige confirmação, só versiona e não roda nenhum compose', async () => {
    const r = (await op(actor('operator'), 'stack.import', { project: 'jellyfin' })) as ConfirmationRequired
    expect(r.confirmation.summary.join(' ')).toContain('Nenhum container é parado ou recriado')
    expect(existsSync(join(root, 'jellyfin', 'capataz.json'))).toBe(false)
    await approveAndExecute(deps, actor('operator'), r.confirmation.id, 'jellyfin')
    expect(JSON.parse(readFileSync(join(root, 'jellyfin', 'capataz.json'), 'utf8'))).toMatchObject({
      project: 'jellyfin',
      projectDirectory: null,
    })
    expect(await gitLog()).toEqual(['operator|Importa jellyfin como stack jellyfin', 'capataz|Inicia o repositório de stacks'])
    expect(calls().filter((c) => c.startsWith('up'))).toEqual([])
  })

  it('cópia: sem acesso ao arquivo original, pede a CLI; com o compose dado, cria a pasta mantendo a base original', async () => {
    await expect(confirmThen(actor('admin'), 'stack.import', { project: 'homeassistant-stack' })).rejects.toThrow(
      '--compose-stdin',
    )
    await confirmThen(actor('admin'), 'stack.import', { project: 'homeassistant-stack', compose: JELLYFIN })
    const meta = JSON.parse(readFileSync(join(root, 'homeassistant-stack', 'capataz.json'), 'utf8'))
    // /opt/homeassistant-stack não existe nesta máquina: a base passa a ser a pasta do stack.
    expect(meta).toMatchObject({ project: 'homeassistant-stack', importedFrom: '/opt/homeassistant-stack/compose.yaml' })
  })

  it('o git nunca versiona dados nem .env da raiz', async () => {
    writeFileSync(join(root, 'jellyfin', '.env'), 'DB_PASSWORD=segredo\n')
    mkdirSync(join(root, 'jellyfin', 'config'))
    writeFileSync(join(root, 'jellyfin', 'config', 'library.db'), 'dados')
    await confirmThen(actor('admin'), 'stack.import', { project: 'jellyfin' })
    const tracked = (await run('git', ['ls-files'], { cwd: root })).stdout.trim().split('\n')
    expect(tracked.sort()).toEqual(['.gitignore', 'jellyfin/capataz.json', 'jellyfin/docker-compose.yml'])
  })
})

describe('edição', () => {
  beforeEach(async () => {
    await confirmThen(actor('admin'), 'stack.import', { project: 'jellyfin' })
    writeFileSync(log, '')
  })

  it('lista com serviços, avisos de latest e de porta aberta', async () => {
    const [s] = await done(actor('viewer'), 'stacks.list', {})
    expect(s).toMatchObject({ name: 'jellyfin', project: 'jellyfin', services: ['app'], running: 1 })
    expect((s as { issues: { message: string }[] }).issues.map((i) => i.message)).toEqual([
      'imagem sem versão fixa (jellyfin/jellyfin:latest)',
      'porta 8096 aberta em todas as interfaces (LAN e IPv6)',
    ])
  })

  it('check mostra o diff, recusa YAML inválido e aponta o perigo novo', async () => {
    const bad = await done(actor('operator'), 'stack.check', { name: 'jellyfin', compose: 'services: [' })
    expect(bad).toMatchObject({ valid: false })
    const risky = JELLYFIN.replace('    image:', '    privileged: true\n    image:')
    const check = await done(actor('operator'), 'stack.check', { name: 'jellyfin', compose: risky })
    expect(check).toMatchObject({ valid: true, introducedDangers: ['app: privileged: true (acesso total ao host)'] })
    expect((check as { diff: string }).diff).toContain('+    privileged: true')
  })

  it('salvar algo seguro: commit com o autor e up -d, sem confirmação', async () => {
    const pinned = JELLYFIN.replace(':latest', ':10.10.7').replace('"8096:8096"', '"127.0.0.1:8096:8096"')
    const r = await done(actor('operator'), 'stack.save', { name: 'jellyfin', compose: pinned })
    expect(r).toMatchObject({ commit: { author: 'operator', message: 'Edita jellyfin pelo painel' } })
    expect(readFileSync(join(root, 'jellyfin', 'docker-compose.yml'), 'utf8')).toBe(pinned)
    expect(calls()).toContain('up jellyfin')
  })

  it('salvar algo perigoso pede confirmação; texto errado não vale; ninguém pelo MCP aprova', async () => {
    const risky = JELLYFIN.replace('"8096:8096"', '"3000:8096"')
    const r = (await op(actor('operator'), 'stack.save', { name: 'jellyfin', compose: risky })) as ConfirmationRequired
    expect(r.status).toBe('confirmation_required')
    expect(r.confirmation.summary.join('\n')).toContain('Cloudflare Tunnel')
    expect(r.confirmation.adminOnly).toBe(true)
    // quem pediu (Operador) não aprova a própria ação perigosa
    await expect(approveAndExecute(deps, actor('operator'), r.confirmation.id, 'jellyfin')).rejects.toThrow('só um Admin aprova')
    await expect(approveAndExecute(deps, actor('admin'), r.confirmation.id, 'outro')).rejects.toThrow('digite exatamente')
    await expect(approveAndExecute(deps, actor('admin', 'mcp'), r.confirmation.id, 'jellyfin')).rejects.toThrow('painel')
    expect(readFileSync(join(root, 'jellyfin', 'docker-compose.yml'), 'utf8')).toBe(JELLYFIN)
    await approveAndExecute(deps, actor('admin'), r.confirmation.id, 'jellyfin')
    expect(readFileSync(join(root, 'jellyfin', 'docker-compose.yml'), 'utf8')).toBe(risky)
    await expect(approveAndExecute(deps, actor('admin'), r.confirmation.id, 'jellyfin')).rejects.toThrow('já foi usada')
  })

  it('Leitor vê o compose com segredos mascarados e não edita', async () => {
    writeFileSync(
      join(root, 'jellyfin', 'docker-compose.yml'),
      `${JELLYFIN}    environment:\n      DB_PASSWORD: hunter2\n      - API_KEY=abc123\n`,
    )
    const detail = await done(actor('viewer'), 'stack.read', { name: 'jellyfin' })
    expect((detail as { compose: string }).compose).not.toMatch(/hunter2|abc123/)
    expect(detail).toMatchObject({ composeRedacted: true })
    await expect(op(actor('viewer'), 'stack.save', { name: 'jellyfin', compose: JELLYFIN })).rejects.toThrow('Leitor')
  })

  it('nome de stack com ../ é recusado na validação', async () => {
    await expect(op(actor('admin'), 'stack.read', { name: '../etc' })).rejects.toThrow()
  })
})

describe('atualização e rollback', () => {
  beforeEach(async () => {
    await confirmThen(actor('admin'), 'stack.import', { project: 'jellyfin' })
  })

  it('update registra as imagens antes e depois; rollback devolve a tag para a imagem antiga', async () => {
    await done(actor('operator'), 'stack.update_images', { name: 'jellyfin' })
    const history = await gitLog()
    expect(history[0]).toBe('operator|Imagens de jellyfin já estavam atualizadas')
    expect(history[1]).toBe('operator|Registra imagens de jellyfin antes de atualizar')
    const before = (await deps.stacks!.git.log('jellyfin', 10)).find((c) => c.message.startsWith('Registra'))!

    // Simula que a imagem mudou desde então.
    host.images.set('jellyfin', [{ service: 'app', ref: 'jellyfin/jellyfin:latest', id: 'sha256:bbb222' }])
    const r = await confirmThen(actor('operator'), 'stack.rollback', { name: 'jellyfin', commit: before.hash })
    expect(host.tagged).toEqual(['sha256:aaa111→jellyfin/jellyfin:latest'])
    expect((r as { output: string }).output).toContain('app: jellyfin/jellyfin:latest')
    expect(calls().filter((c) => c === 'up jellyfin').length).toBeGreaterThanOrEqual(2)
  })

  it('rollback para commit de outro stack é recusado', async () => {
    const [init] = (await deps.stacks!.git.log(undefined, 50)).slice(-1)
    await expect(
      confirmThen(actor('admin'), 'stack.rollback', { name: 'jellyfin', commit: init!.hash }),
    ).rejects.toThrow('não é do stack')
  })
})

describe('atualizar a versão de um serviço', () => {
  beforeEach(async () => {
    await confirmThen(actor('admin'), 'stack.import', { project: 'jellyfin' })
    deps.stacks!.healthTimeoutMs = 60
    deps.stacks!.healthPollMs = 10
  })
  const compose = () => readFileSync(join(root, 'jellyfin', 'docker-compose.yml'), 'utf8')

  it('troca só a imagem no compose (o resto do arquivo fica igual), commita e aplica', async () => {
    const r = await done(actor('operator'), 'stack.set_image', { name: 'jellyfin', service: 'app', image: 'jellyfin/jellyfin:10.11.2' })
    expect(compose()).toBe(JELLYFIN.replace('jellyfin/jellyfin:latest', 'jellyfin/jellyfin:10.11.2'))
    expect(r.commit.message).toBe('Atualiza app de jellyfin: jellyfin/jellyfin:latest → jellyfin/jellyfin:10.11.2')
    expect(calls()).toEqual(expect.arrayContaining(['pull jellyfin', 'up jellyfin']))
  })

  it('não ficou saudável: volta sozinho para o compose e as imagens de antes', async () => {
    host.containers.get('jellyfin')!.health = 'unhealthy'
    await expect(done(actor('operator'), 'stack.set_image', { name: 'jellyfin', service: 'app', image: 'jellyfin/jellyfin:10.11.2' })).rejects.toThrow(
      /não ficou saudável.*Voltei sozinho/,
    )
    expect(compose()).toBe(JELLYFIN)
    expect((await gitLog())[0]).toMatch(/^operator\|Volta jellyfin para [0-9a-f]{7}$/)
  })

  it('a versão nova não baixa: nada muda; imagem de variável e serviço inexistente são recusados', async () => {
    const before = await gitLog()
    await expect(done(actor('operator'), 'stack.set_image', { name: 'jellyfin', service: 'app', image: 'jellyfin/jellyfin:nao-existe' })).rejects.toThrow(
      /não consegui baixar/,
    )
    expect(compose()).toBe(JELLYFIN)
    expect((await gitLog()).filter((l) => !l.includes('Registra'))).toEqual(before.filter((l) => !l.includes('Registra')))
    await expect(done(actor('operator'), 'stack.set_image', { name: 'jellyfin', service: 'db', image: 'x:1' })).rejects.toThrow(/não tem o serviço/)
    writeFileSync(join(root, 'jellyfin', 'docker-compose.yml'), JELLYFIN.replace('jellyfin/jellyfin:latest', '${IMAGEM}'))
    await expect(done(actor('operator'), 'stack.set_image', { name: 'jellyfin', service: 'app', image: 'x:1' })).rejects.toThrow(/variável/)
    await expect(op(actor('viewer'), 'stack.set_image', { name: 'jellyfin', service: 'app', image: 'x:1' })).rejects.toThrow(/não permite/)
  })

  it('atualizar imagens (mesma tag) também confere a saúde e volta se precisar', async () => {
    host.containers.get('jellyfin')!.running = false
    host.containers.get('jellyfin')!.status = 'Exited (1) 2 seconds ago'
    await expect(done(actor('operator'), 'stack.update_images', { name: 'jellyfin' })).rejects.toThrow(/Exited \(1\).*Voltei sozinho/)
  })
})

describe('cópia dos dados antes de atualizar', () => {
  let snapRoot: string
  let media: string
  const conf = () => join(root, 'jellyfin', 'config', 'library.db')
  beforeEach(async () => {
    await confirmThen(actor('admin'), 'stack.import', { project: 'jellyfin' })
    deps.stacks!.healthTimeoutMs = 60
    deps.stacks!.healthPollMs = 10
    snapRoot = mkdtempSync(join(tmpdir(), 'capataz-snaps-'))
    media = mkdtempSync(join(tmpdir(), 'capataz-midia-'))
    mkdirSync(join(root, 'jellyfin', 'config'), { recursive: true })
    writeFileSync(conf(), 'banco versão 10.10')
    host.mountList.push(
      { container: 'jellyfin', running: true, source: join(root, 'jellyfin', 'config'), destination: '/config', type: 'bind', stack: 'jellyfin' },
      { container: 'jellyfin', running: true, source: media, destination: '/media', type: 'bind', stack: 'jellyfin' },
      { container: 'jellyfin', running: true, source: '/etc/localtime', destination: '/etc/localtime', type: 'bind', stack: 'jellyfin' },
    )
    deps = { ...deps, snapshots: new SnapshotService(host, deps.stacks!, snapRoot, { maxBytes: 1e9 }) }
  })

  it('plano: pasta do stack entra; mídia e sistema ficam de fora, com o motivo', async () => {
    const plan = await done(actor('viewer'), 'stack.snapshot_plan', { name: 'jellyfin' })
    expect(plan.included.map((i: { destination: string }) => i.destination)).toEqual(['/config'])
    expect(plan.excluded.map((e: { destination: string; why: string }) => `${e.destination}:${e.why.split(' ')[0]}`)).toEqual(['/media:fora', '/etc/localtime:sistema'])
    expect(plan.totalBytes).toBeGreaterThan(0)

    await done(actor('operator'), 'stack.snapshot_include', { name: 'jellyfin', paths: [media] })
    const again = await done(actor('viewer'), 'stack.snapshot_plan', { name: 'jellyfin' })
    expect(again.included.map((i: { destination: string }) => i.destination)).toEqual(['/config', '/media'])
  })

  it('atualiza com cópia antes: para, copia, sobe; a atualização segue', async () => {
    await done(actor('operator'), 'stack.set_image', { name: 'jellyfin', service: 'app', image: 'jellyfin/jellyfin:10.11.2' })
    const snaps = await done(actor('viewer'), 'stack.snapshots', { name: 'jellyfin' })
    expect(snaps).toHaveLength(1)
    expect(snaps[0]).toMatchObject({ reason: 'antes de app → jellyfin/jellyfin:10.11.2', by: 'operator' })
    expect(host.tasks).toEqual(['du', 'copia'])
    const c = calls()
    expect(c.indexOf('stop jellyfin')).toBeLessThan(c.indexOf('start jellyfin'))
    expect(c.indexOf('start jellyfin')).toBeLessThan(c.lastIndexOf('up jellyfin'))
  })

  it('a versão nova "migra" o banco e não sobe: voltam as imagens E os dados', async () => {
    const real = host.runTask.bind(host)
    host.runTask = async (spec) => {
      const r = await real(spec)
      if (spec.cmd[3] === 'copia') writeFileSync(conf(), 'banco migrado para 10.11') // o que a versão nova faria
      return r
    }
    host.containers.get('jellyfin')!.health = 'unhealthy'
    await expect(done(actor('operator'), 'stack.set_image', { name: 'jellyfin', service: 'app', image: 'jellyfin/jellyfin:10.11.2' })).rejects.toThrow(
      /Voltei sozinho para a versão anterior e os dados de antes/,
    )
    expect(readFileSync(conf(), 'utf8')).toBe('banco versão 10.10')
    expect(compose()).toBe(JELLYFIN)
  })

  it('stack sem dados atualiza sem cópia; atualização sem efeito não gasta cópia', async () => {
    host.mountList.length = 0 // nenhum volume nem pasta do stack
    await done(actor('operator'), 'stack.update_images', { name: 'jellyfin' })
    expect(host.tasks).toEqual([]) // nada a medir nem a copiar
    host.mountList.push({ container: 'jellyfin', running: true, source: join(root, 'jellyfin', 'config'), destination: '/config', type: 'bind', stack: 'jellyfin' })
    await expect(done(actor('operator'), 'stack.set_image', { name: 'jellyfin', service: 'app', image: 'jellyfin/jellyfin:latest' })).rejects.toThrow(/já pede/)
    expect(host.tasks).toEqual([]) // não copiou nada para uma atualização que não ia acontecer
  })

  it('manifesto forjado: id com "..", destino trocado para /etc ou fora do stack — tudo recusado', async () => {
    const snap = await done(actor('operator'), 'stack.snapshot_create', { name: 'jellyfin' })
    const dir = join(snapRoot, 'jellyfin')
    // 1) destino trocado no manifesto
    const mpath = join(dir, snap.id, 'manifest.json')
    const forged = { ...snap, items: snap.items.map((i: { source: string }) => ({ ...i, source: '/etc/cron.d' })) }
    writeFileSync(mpath, JSON.stringify(forged))
    await expect(confirmThen(actor('admin'), 'stack.snapshot_restore', { name: 'jellyfin', id: snap.id })).rejects.toThrow(/restauração recusada/)
    writeFileSync(mpath, JSON.stringify({ ...snap, items: snap.items.map((i: { source: string }) => ({ ...i, source: media })) }))
    await expect(confirmThen(actor('admin'), 'stack.snapshot_restore', { name: 'jellyfin', id: snap.id })).rejects.toThrow(/não é uma pasta de dados/)
    // 2) id com ".." dentro do manifesto: ignorado pela lista e pela limpeza
    const victim = mkdtempSync(join(tmpdir(), 'capataz-vitima-'))
    writeFileSync(join(victim, 'importante'), 'x')
    mkdirSync(join(dir, 'aaaaaa'))
    writeFileSync(join(dir, 'aaaaaa', 'manifest.json'), JSON.stringify({ ...snap, id: `../../../../..${victim}`, createdAt: 0 }))
    for (let i = 0; i < 4; i++) await done(actor('operator'), 'stack.snapshot_create', { name: 'jellyfin' })
    expect(existsSync(join(victim, 'importante'))).toBe(true)
    expect((await done(actor('viewer'), 'stack.snapshots', { name: 'jellyfin' })).every((x: { id: string }) => !x.id.includes('..'))).toBe(true)
  })

  it('pastas extras: raiz e pastas do sistema nunca; somente leitura fica de fora', async () => {
    for (const bad of ['/', '/etc', '/var', '/var/run', '/root/.ssh', '/srv', '/srv/../etc', 'relativo']) {
      await expect(done(actor('operator'), 'stack.snapshot_include', { name: 'jellyfin', paths: [bad] })).rejects.toThrow()
    }
    host.mountList.push({ container: 'jellyfin', running: true, source: join(root, 'jellyfin', 'ro'), destination: '/ro', type: 'bind', stack: 'jellyfin', rw: false })
    mkdirSync(join(root, 'jellyfin', 'ro'))
    const plan = await done(actor('viewer'), 'stack.snapshot_plan', { name: 'jellyfin' })
    expect(plan.included.map((i: { destination: string }) => i.destination)).toEqual(['/config'])
  })

  it('guarda só as 3 últimas; limite de tamanho; sem cópia quando pedido; restaurar exige Admin e confirmação', async () => {
    for (let i = 0; i < 4; i++) await done(actor('operator'), 'stack.snapshot_create', { name: 'jellyfin' })
    const snaps = await done(actor('viewer'), 'stack.snapshots', { name: 'jellyfin' })
    expect(snaps).toHaveLength(3)

    writeFileSync(conf(), 'mudou depois')
    await expect(op(actor('operator'), 'stack.snapshot_restore', { name: 'jellyfin', id: snaps[0].id })).rejects.toThrow(/só Admin/)
    await confirmThen(actor('admin'), 'stack.snapshot_restore', { name: 'jellyfin', id: snaps[0].id })
    expect(readFileSync(conf(), 'utf8')).toBe('banco versão 10.10')

    deps = { ...deps, snapshots: new SnapshotService(host, deps.stacks!, snapRoot, { maxBytes: 1 }) }
    await expect(done(actor('operator'), 'stack.update_images', { name: 'jellyfin' })).rejects.toThrow(/acima do limite/)
    await done(actor('operator'), 'stack.update_images', { name: 'jellyfin', snapshot: false })
  })
})

const compose = () => readFileSync(join(root, 'jellyfin', 'docker-compose.yml'), 'utf8')

describe('atualização automática de madrugada', () => {
  const sent: string[] = []
  let statusDir: string
  let auto: AutoUpdater
  const at = (utcHour: number, minute = 0, day = 10) => Date.UTC(2026, 10, day, utcHour, minute) // SP = UTC-3
  beforeEach(async () => {
    await confirmThen(actor('admin'), 'stack.import', { project: 'jellyfin' })
    deps.stacks!.healthTimeoutMs = 60
    deps.stacks!.healthPollMs = 10
    writeFileSync(join(root, 'jellyfin', 'docker-compose.yml'), JELLYFIN.replace('jellyfin/jellyfin:latest', 'jellyfin/jellyfin:10.10.7'))
    host.containers.get('jellyfin')!.image = 'jellyfin/jellyfin:10.10.7'
    host.images.set('jellyfin', [{ service: 'app', ref: 'jellyfin/jellyfin:10.10.7', id: 'sha256:aaa111' }])
    statusDir = mkdtempSync(join(tmpdir(), 'capataz-bk-'))
    sent.length = 0
    const fakeRegistry = (async (input: string | URL) =>
      String(input).includes('jellyfin/jellyfin')
        ? Response.json({ results: [{ name: '10.11.2' }, { name: '11.0.0' }], next: null })
        : new Response('', { status: 404 })) as unknown as typeof fetch
    const alerts = new AlertService(deps.db, host, { snapshot: () => ({ intervalMs: 1, samples: [] }) }, { send: async (t: string) => (sent.push(t), true) }, {
      diskPercent: 90,
      memoryPercent: 90,
      publicUrl: null,
      backupStatusDir: statusDir,
      stacks: deps.stacks,
      fetchImpl: fakeRegistry,
    })
    auto = new AutoUpdater(deps.db, deps, alerts, { hour: 4, timeZone: 'America/Sao_Paulo' })
  })
  const backupOk = (ms: number) => writeFileSync(join(statusDir, 'ok'), String(Math.floor(ms / 1000)))

  it('hora local de São Paulo; versão menor sim, maior fica para você; uma vez por dia', async () => {
    expect(localParts(at(7, 31), 'America/Sao_Paulo')).toMatchObject({ hour: 4, minute: 31 })
    await done(actor('operator'), 'stack.set_auto_update', { name: 'jellyfin', mode: 'minor' })
    backupOk(at(6, 5))
    expect(await auto.tick(at(7, 10))).toBeNull() // 04:10: cedo
    const r = (await auto.tick(at(7, 31)))!
    expect(r.skipped).toBeNull()
    expect(r.results).toEqual([
      { stack: 'jellyfin', service: 'app', change: '→ 10.11.2', ok: true, message: null },
      { stack: 'jellyfin', service: 'app', change: '→ 11.0.0', ok: null, message: 'versão maior: fica para você decidir' },
    ])
    expect(readFileSync(join(root, 'jellyfin', 'docker-compose.yml'), 'utf8')).toContain('jellyfin/jellyfin:10.11.2')
    expect((await gitLog()).some((l) => l.startsWith('atualização automática|Atualiza app de jellyfin'))).toBe(true)
    expect(sent.at(-1)).toMatch(/^🔄 Atualizações da madrugada\n✅ jellyfin\/app → 10.11.2/)
    expect(await auto.tick(at(8, 0))).toBeNull() // já rodou hoje
  })

  it('"só build": não troca versão; backup atrasado: não mexe em nada e avisa', async () => {
    await done(actor('operator'), 'stack.set_auto_update', { name: 'jellyfin', mode: 'build' })
    backupOk(at(6, 5))
    const r = (await auto.tick(at(7, 31)))!
    expect(r.results.filter((x) => x.ok !== null)).toEqual([])
    expect(readFileSync(join(root, 'jellyfin', 'docker-compose.yml'), 'utf8')).toContain('10.10.7')

    backupOk(at(6, 5, 8)) // dois dias antes
    const late = (await auto.tick(at(7, 31, 11)))!
    expect(late.skipped).toBe('nada foi atualizado: o backup está atrasado')
    expect(sent.at(-1)).toBe('🟠 Atualização automática pulada: o backup está atrasado.')
    const info = await done(actor('viewer'), 'stack.snapshots', { name: 'jellyfin' }).catch(() => null)
    expect(info).toBeNull() // sem pasta de cópias configurada neste teste
  })
})

describe('assistente de espaço', () => {
  beforeEach(async () => {
    await confirmThen(actor('admin'), 'stack.import', { project: 'jellyfin' })
    await done(actor('operator'), 'stack.update_images', { name: 'jellyfin', snapshot: false }) // grava o lock com sha256:aaa111
    host.imageList.push(
      { id: 'sha256:aaa111', tags: ['jellyfin/jellyfin:latest'], sizeBytes: 900_000_000, createdAt: 0, containers: 1 },
      { id: 'sha256:be1a00000000', tags: ['jellyfin/jellyfin:10.9.0'], sizeBytes: 800_000_000, createdAt: 0, containers: 0 },
      { id: 'sha256:501a0000000', tags: [], sizeBytes: 100_000_000, createdAt: 0, containers: 0 },
    )
    deps = { ...deps, disk: new DiskService(deps.db, host, deps.stacks) }
  })

  it('relatório: ponto de volta marcado, volume do Capataz protegido, cache de build', async () => {
    await expect(done(actor('viewer'), 'disk.scan', {})).rejects.toThrow(/não permite/) // medir é de Operador para cima
    const rep = await done(actor('admin'), 'disk.report', {})
    expect(rep.images.find((i: { id: string }) => i.id === 'sha256:aaa111').rollbackFor).toEqual(['jellyfin'])
    expect(rep.volumes.map((v: { name: string; protected: boolean }) => `${v.name}:${v.protected}`).sort()).toEqual([
      'capataz_capataz-data:true',
      'orfao_dados:false',
    ])
    expect(rep.buildCacheReclaimableBytes).toBe(4_000_000_000)
  })

  it('remove um item por vez, com confirmação; em uso e protegido são recusados', async () => {
    await expect(confirmThen(actor('admin'), 'image.remove', { id: 'sha256:aaa111' })).rejects.toThrow(/em uso/)
    const r = await op(actor('admin'), 'image.remove', { id: 'sha256:be1a00000000' })
    expect((r as ConfirmationRequired).confirmation.typeToConfirm).toBe('jellyfin/jellyfin')
    await approveAndExecute(deps, actor('admin'), (r as ConfirmationRequired).confirmation.id, 'jellyfin/jellyfin')
    expect(host.removedImages).toEqual(['sha256:be1a00000000'])
    await expect(op(actor('operator'), 'image.remove', { id: 'sha256:501a0000000' })).rejects.toThrow(/só Admin|não permite/)

    await expect(confirmThen(actor('admin'), 'volume.remove', { name: 'capataz_capataz-data' })).rejects.toThrow(/do Capataz/)
    host.mountList.push({ container: 'jellyfin', running: true, source: '/var/lib/docker/volumes/x', destination: '/x', type: 'volume', name: 'em_uso', stack: 'jellyfin' })
    host.volumes.set('em_uso', { sizeBytes: 1, labels: {} })
    await expect(confirmThen(actor('admin'), 'volume.remove', { name: 'em_uso' })).rejects.toThrow(/em uso por jellyfin/)
    await confirmThen(actor('admin'), 'volume.remove', { name: 'orfao_dados' })
    expect(host.volumes.has('orfao_dados')).toBe(false)

    await confirmThen(actor('admin'), 'build_cache.prune', {})
    expect(host.calls).toContain('builder-prune')
  })

  it('mede as pastas montadas (sistema fica de fora)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'capataz-du-'))
    writeFileSync(join(dir, 'filme.mkv'), Buffer.alloc(300_000))
    host.mountList.push(
      { container: 'jellyfin', running: true, source: dir, destination: '/media', type: 'bind', stack: 'jellyfin' },
      { container: 'jellyfin', running: true, source: '/etc/localtime', destination: '/etc/localtime', type: 'bind', stack: 'jellyfin' },
    )
    const rep = await done(actor('admin'), 'disk.scan', {})
    expect(rep.scan.items).toEqual([{ source: dir, bytes: expect.any(Number), containers: ['jellyfin'], stacks: ['jellyfin'] }])
    expect(rep.scan.items[0].bytes).toBeGreaterThanOrEqual(300_000)
  })
})

describe('endereços HTTPS dos apps', () => {
  let appsDir: string
  let open: Set<number>
  beforeEach(async () => {
    await confirmThen(actor('admin'), 'stack.import', { project: 'jellyfin' })
    appsDir = mkdtempSync(join(tmpdir(), 'capataz-caddy-'))
    open = new Set([8096, 5055])
    const routes = new RouteService(
      deps.stacks!,
      host,
      { domain: '100-64-1-2.sslip.io', appsDir, caddyContainer: 'capataz-caddy-1', upstreamHost: '100.64.1.2', httpsPort: 443 },
      async (_h, port) => open.has(port),
    )
    deps = { ...deps, routes }
  })
  const file = () => readFileSync(join(appsDir, 'capataz-apps.caddy'), 'utf8')

  it('cria o endereço, gera o arquivo do Caddy, valida, recarrega e versiona', async () => {
    const r = await done(actor('operator'), 'stack.set_routes', { name: 'jellyfin', routes: [{ host: 'jellyfin', port: 8096 }] })
    expect(r).toEqual([
      { stack: 'jellyfin', host: 'jellyfin', port: 8096, fqdn: 'jellyfin.100-64-1-2.sslip.io', url: 'https://jellyfin.100-64-1-2.sslip.io', upstream: '100.64.1.2:8096' },
    ])
    expect(file()).toContain('jellyfin.100-64-1-2.sslip.io {\n\ttls internal\n\treverse_proxy 100.64.1.2:8096\n}')
    expect(host.caddyCalls).toEqual(['validate', 'reload'])
    expect((await gitLog())[0]).toBe('operator|Endereços HTTPS de jellyfin: jellyfin→8096')
    const list = await done(actor('viewer'), 'routes.list', {})
    expect(list).toMatchObject({ enabled: true, domain: '100-64-1-2.sslip.io', routes: [{ host: 'jellyfin' }] })
  })

  it('porta que não responde, nome inválido ou reservado são recusados', async () => {
    await expect(done(actor('operator'), 'stack.set_routes', { name: 'jellyfin', routes: [{ host: 'whisper', port: 10300 }] })).rejects.toThrow(/127\.0\.0\.1/)
    await expect(done(actor('operator'), 'stack.set_routes', { name: 'jellyfin', routes: [{ host: 'Jelly_Fin', port: 8096 }] })).rejects.toThrow(/minúsculas/)
    await expect(done(actor('operator'), 'stack.set_routes', { name: 'jellyfin', routes: [{ host: 'capataz', port: 8096 }] })).rejects.toThrow(/reservado/)
    await expect(done(actor('viewer'), 'stack.set_routes', { name: 'jellyfin', routes: [] })).rejects.toThrow(/não permite/)
    expect(host.caddyCalls).toEqual([])
  })

  it('capataz.json forjado com diretivas do Caddy na porta ou no nome: nada disso chega ao arquivo', async () => {
    const meta = join(root, 'jellyfin', 'capataz.json')
    const raw = JSON.parse(readFileSync(meta, 'utf8'))
    raw.settings = { routes: [{ host: 'ok', port: 8096 }, { host: 'x', port: '1\n\thandle_path /k/* {\n\t\tfile_server\n\t}' }, { host: 'a {\n}\nb', port: 80 }] }
    writeFileSync(meta, JSON.stringify(raw))
    await deps.routes!.apply()
    expect(file()).not.toMatch(/handle_path|file_server|^b/m)
    expect(file()).toContain('ok.100-64-1-2.sslip.io {')
    expect((await done(actor('viewer'), 'routes.list', {})).routes.map((r: { host: string }) => r.host)).toEqual(['ok'])
  })

  it('o Caddy recusou: o arquivo e o capataz.json voltam ao que eram', async () => {
    await done(actor('operator'), 'stack.set_routes', { name: 'jellyfin', routes: [{ host: 'jellyfin', port: 8096 }] })
    const good = file()
    host.caddyValid = false
    await expect(done(actor('operator'), 'stack.set_routes', { name: 'jellyfin', routes: [{ host: 'filmes', port: 8096 }] })).rejects.toThrow(/Caddy recusou/)
    expect(file()).toBe(good)
    expect((await done(actor('viewer'), 'routes.list', {})).routes.map((r: { host: string }) => r.host)).toEqual(['jellyfin'])
  })
})

describe('portão de perigo em todo up', () => {
  beforeEach(async () => {
    await confirmThen(actor('admin'), 'stack.import', { project: 'jellyfin' })
    deps.stacks!.healthTimeoutMs = 60
    deps.stacks!.healthPollMs = 10
  })
  const composePath = () => join(root, 'jellyfin', 'docker-compose.yml')

  it('compose mudado por fora com privileged: o up é recusado até um Admin salvar pelo editor', async () => {
    writeFileSync(composePath(), JELLYFIN.replace('image: jellyfin/jellyfin:latest', 'image: jellyfin/jellyfin:latest\n    privileged: true'))
    await expect(done(actor('operator'), 'stack.up', { name: 'jellyfin' })).rejects.toThrow(/nenhum Admin aprovou/)
    await expect(done(actor('admin'), 'stack.update_images', { name: 'jellyfin', snapshot: false })).rejects.toThrow()
    expect(calls().filter((c) => c === 'up jellyfin')).toEqual([])
  })

  it('trocar a imagem de um serviço que já tem poder sobre o host pede Admin', async () => {
    const risky = JELLYFIN.replace('image: jellyfin/jellyfin:latest', 'image: jellyfin/jellyfin:latest\n    network_mode: host')
    await confirmThen(actor('admin'), 'stack.save', { name: 'jellyfin', compose: risky, apply: false })
    const r = (await op(actor('operator'), 'stack.set_image', { name: 'jellyfin', service: 'app', image: 'evil/agent:1' })) as ConfirmationRequired
    expect(r.status).toBe('confirmation_required')
    expect(r.confirmation.adminOnly).toBe(true)
    await expect(approveAndExecute(deps, actor('operator'), r.confirmation.id, 'jellyfin')).rejects.toThrow(/só um Admin/)
    const viaAgent = (await op({ ...actor('admin'), channel: 'mcp' }, 'stack.update_images', { name: 'jellyfin' })) as ConfirmationRequired
    expect(viaAgent.status).toBe('confirmation_required')
  })
})

describe('manutenção destrutiva', () => {
  it('remover container: Operador não pode; Admin confirma digitando o nome; rodando é recusado', async () => {
    await expect(op(actor('operator'), 'container.remove', { ref: 'parado' })).rejects.toThrow('não permite')
    const r = (await op(actor('admin'), 'container.remove', { ref: 'parado' })) as ConfirmationRequired
    expect(r.confirmation).toMatchObject({ typeToConfirm: 'parado', target: 'parado' })
    expect(host.calls).toEqual([])
    await approveAndExecute(deps, actor('admin'), r.confirmation.id, 'parado')
    expect(host.calls).toEqual(['remove:parado'])
    await expect(confirmThen(actor('admin'), 'container.remove', { ref: 'jellyfin' })).rejects.toThrow('está rodando')
    await expect(op(actor('admin'), 'container.remove', { ref: 'capataz' })).rejects.toThrow('protegido')
  })

  it('prune avisa que leva as imagens de rollback', async () => {
    const r = (await op(actor('admin'), 'images.prune', {})) as ConfirmationRequired
    expect(r.confirmation.summary.join(' ')).toContain('rollback')
    expect(r.confirmation.typeToConfirm).toBe('limpar')
    await approveAndExecute(deps, actor('admin'), r.confirmation.id, 'limpar')
    expect(host.pruned).toBe(1)
  })

  it('confirmação expirada não executa', async () => {
    const r = (await op(actor('admin'), 'images.prune', {})) as ConfirmationRequired
    deps.db.prepare('update confirmations set expires_at = 0 where id = ?').run(r.confirmation.id)
    await expect(approveAndExecute(deps, actor('admin'), r.confirmation.id, 'limpar')).rejects.toThrow('expirou')
    expect(host.pruned).toBe(0)
  })
})

describe('análise de compose', () => {
  it('aponta o que dá poder sobre o host', () => {
    const issues = analyzeCompose({
      services: {
        a: { image: 'nginx:1.27', network_mode: 'host', volumes: ['/var/run/docker.sock:/sock', '/srv/x:/x'] },
        b: { image: 'redis', cap_add: ['NET_ADMIN'], ports: ['127.0.0.1:8080:80', '8080:80'] },
      },
    })
    expect(issues.map((i) => `${i.level}:${i.service}:${i.message}`)).toEqual([
      'danger:a:network_mode: host',
      'danger:a:monta /var/run/docker.sock do host: pasta do sistema (/var)',
      'warning:b:imagem sem versão fixa (redis)',
      'danger:b:cap_add: NET_ADMIN',
      'danger:b:porta 8080: a rota antiga do Cloudflare Tunnel publica essa porta na internet (inclusive em 127.0.0.1)',
      'danger:b:porta 8080: a rota antiga do Cloudflare Tunnel publica essa porta na internet (inclusive em 127.0.0.1)',
    ])
  })

  it('pega os desvios que os revisores acharam', () => {
    const msgs = (doc: unknown, ctx = { stacksRoot: '/srv/docker', projectDir: '/srv/docker/app' }) =>
      analyzeCompose(doc, ctx).filter((i) => i.level === 'danger').map((i) => i.message)
    const svc = (extra: Record<string, unknown>) => ({ services: { a: { image: 'x:1', ...extra } } })
    expect(msgs(svc({ volumes: [{ type: 'bind', source: '/.', target: '/h' }] }))[0]).toMatch(/raiz do host/)
    expect(msgs(svc({ volumes: [{ type: 'bind', source: '/srv/../', target: '/h' }] }))[0]).toMatch(/raiz do host/)
    expect(msgs(svc({ volumes: ['/var/run:/r'] }))[0]).toMatch(/sistema/)
    expect(msgs(svc({ volumes: ['/root/.ssh:/k'] }))[0]).toMatch(/sistema/)
    expect(msgs(svc({ volumes: ['/srv/docker:/stacks'] }))[0]).toMatch(/todos os stacks/)
    expect(msgs(svc({ volumes: ['/srv/docker/outro/.env:/e'] }))[0]).toMatch(/outro stack/)
    expect(msgs(svc({ volumes: ['/srv/docker/app/config:/c', '/etc/localtime:/etc/localtime:ro'] }))).toEqual([])
    expect(msgs({ services: { a: { image: 'x:1', volumes: [{ type: 'volume', source: 'r', target: '/h' }] } }, volumes: { r: { driver_opts: { type: 'none', o: 'bind', device: '/' } } } })[0]).toMatch(/raiz do host/)
    expect(msgs({ services: { a: { image: 'x:1', networks: ['p'] } }, networks: { p: { external: true, name: 'capataz_internal' } } })[0]).toMatch(/Docker do servidor/)
    expect(msgs(svc({ network_mode: 'container:capataz-core-1' }))[0]).toMatch(/container:/)
    expect(msgs(svc({ network_mode: 'service:vpn' }))).toEqual([])
    expect(msgs(svc({ volumes_from: ['capataz-core-1'] }))[0]).toMatch(/volumes_from/)
    expect(msgs(svc({ security_opt: ['seccomp:unconfined'] }))[0]).toMatch(/security_opt/)
    expect(msgs(svc({ userns_mode: 'host' }))[0]).toMatch(/userns_mode/)
    expect(msgs(svc({ ports: ['127.0.0.1:3000:80'] }))[0]).toMatch(/Cloudflare/)
    expect(msgs(svc({ container_name: 'capataz-core-2' }))[0]).toMatch(/reservado/)
    expect(msgs({ services: { a: { image: 'x:1' } }, secrets: { s: { file: '/etc/shadow' } } })[0]).toMatch(/shadow/)
    // pasta-base do próprio stack fora da raiz (ex.: Home Assistant em /opt) é dado do app
    expect(msgs(svc({ volumes: ['/opt/ha/config:/config'] }), { stacksRoot: '/srv/docker', projectDir: '/opt/ha' })).toEqual([])
  })

  it('mascara segredos do compose para quem só lê', () => {
    expect(redactCompose('      POSTGRES_PASSWORD: s3nha\n      - JWT_SECRET=abc\n      TZ: America/Sao_Paulo\n')).toBe(
      '      POSTGRES_PASSWORD: «redacted»\n      - JWT_SECRET=«redacted»\n      TZ: America/Sao_Paulo\n',
    )
  })
})
