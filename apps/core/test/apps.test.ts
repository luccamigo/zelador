import { ALL_HOSTS, type AppSpec, type ConfirmationRequired, type Role } from '@capataz/shared'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { buildEnv, generateCompose, MASK, parseEnvFile } from '../src/apps/compose-gen.js'
import { AppService } from '../src/apps/service.js'
import { classifyGitUrl, SourceManager } from '../src/apps/source.js'
import { openDb } from '../src/db.js'
import { approveAndExecute, executeOp, type ExecDeps } from '../src/ops/execute.js'
import type { Actor } from '../src/ops/policy.js'
import { run } from '../src/stacks/run.js'
import { StackService } from '../src/stacks/service.js'
import { FakeHost } from './fake-host.js'

const FAKE_COMPOSE = fileURLToPath(new URL('./fake-compose.mjs', import.meta.url))
const TS_IP = '100.64.0.1'

const actor = (role: Role): Actor => ({
  userId: role === 'admin' ? 1 : 2,
  username: role,
  bindings: [{ hostId: ALL_HOSTS, role }],
  channel: 'ui',
})

let base: string
let root: string
let host: FakeHost
let apps: AppService
let deps: ExecDeps

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'capataz-apps-'))
  root = join(base, 'stacks')
  mkdirSync(root)
  process.env.FAKE_COMPOSE_LOG = join(base, 'compose.log')
  host = new FakeHost()
  const db = openDb(':memory:')
  const stacks = new StackService(root, host, FAKE_COMPOSE)
  apps = new AppService(db, stacks, host, new SourceManager(join(base, 'data'), true), {
    dataDir: join(base, 'data'),
    tailscaleIp: TS_IP,
    healthPollMs: 5,
    healthTimeoutMs: 500,
  })
  deps = { db, host, stacks, apps, tailscaleIp: TS_IP }
})

/** Simula o container que o `compose up` criaria (o compose falso não fala com o FakeHost). */
const container = (app: string, running = true) =>
  host.containers.set(`${app}-app-1`, { name: `${app}-app-1`, running, protected: false, stack: app })

const run$ = async (a: Actor, name: string, input: unknown) => {
  const r = await executeOp(deps, a, name, input)
  if (r.status !== 'done') throw new Error(`veio confirmação: ${JSON.stringify(r.confirmation.summary)}`)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return r.result as any
}
const deployed = async (id: string) => {
  await apps.idle()
  return apps.log(id, 0)
}
const tracked = async () => (await run('git', ['ls-files'], { cwd: root })).stdout.trim().split('\n')

const imageSpec = (over: Partial<AppSpec> = {}): AppSpec => ({
  name: 'kuma',
  source: { type: 'image', image: 'louislam/uptime-kuma:1' },
  env: [
    { key: 'TZ', value: 'America/Sao_Paulo', secret: false },
    { key: 'ADMIN_PASSWORD', generate: true, secret: true },
  ],
  ports: [{ container: 3001, host: 3001, bind: 'tailscale', protocol: 'tcp' }],
  volumes: [{ target: '/app/data', kind: 'volume' }],
  memoryMb: 256,
  ...over,
})

describe('app a partir de imagem', () => {
  it('cria, gera segredo fora do git, faz deploy e fica saudável', async () => {
    container('kuma')
    const { deploymentId } = await run$(actor('operator'), 'app.create', { spec: imageSpec() })
    const log = await deployed(deploymentId)
    expect(log.deployment.status).toBe('healthy')
    expect(log.log).toContain('✓ app no ar e saudável')

    const compose = readFileSync(join(root, 'kuma', 'compose.yaml'), 'utf8')
    expect(compose).toContain(`${TS_IP}:3001:3001`)
    expect(compose).toContain('data-app-data:/app/data')
    expect(compose).toContain('memory: 256M')

    const env = parseEnvFile(readFileSync(join(root, 'kuma', '.env'), 'utf8'))
    expect(env.get('ADMIN_PASSWORD')).toMatch(/^[\w-]{32}$/)
    expect(await tracked()).toEqual(['.gitignore', 'kuma/capataz.json', 'kuma/compose.yaml'])
    const meta = readFileSync(join(root, 'kuma', 'capataz.json'), 'utf8')
    expect(meta).not.toContain(env.get('ADMIN_PASSWORD')!)

    const detail = await run$(actor('viewer'), 'app.read', { name: 'kuma' })
    expect(detail.spec.env.find((e: { key: string }) => e.key === 'ADMIN_PASSWORD').value).toBe(MASK)
    expect(detail.urls).toEqual([`http://${TS_IP}:3001`])
  })

  it('porta 3000 em todas as interfaces pede confirmação (rota antiga do tunnel)', async () => {
    const spec = imageSpec({ ports: [{ container: 3001, host: 3000, bind: 'all', protocol: 'tcp' }] })
    const preview = await run$(actor('operator'), 'app.preview', { spec })
    expect(preview.issues.map((i: { level: string }) => i.level)).toContain('danger')
    const r = (await executeOp(deps, actor('operator'), 'app.create', { spec })) as ConfirmationRequired
    expect(r.status).toBe('confirmation_required')
    expect(r.confirmation.summary.join(' ')).toContain('Cloudflare Tunnel')
    expect(existsSync(join(root, 'kuma'))).toBe(false)
  })

  it('Leitor não cria app; nome já usado é recusado', async () => {
    await expect(executeOp(deps, actor('viewer'), 'app.create', { spec: imageSpec() })).rejects.toThrow('Leitor')
    mkdirSync(join(root, 'kuma'))
    await expect(run$(actor('operator'), 'app.create', { spec: imageSpec() })).rejects.toThrow('já existe')
  })

  it('container que cai depois do up marca o deploy como falho', async () => {
    container('kuma', false)
    const { deploymentId } = await run$(actor('operator'), 'app.create', { spec: imageSpec() })
    const log = await deployed(deploymentId)
    expect(log.deployment).toMatchObject({ status: 'failed', error: expect.stringContaining('não ficou de pé') })
  })

  it('alterar variáveis mantém o segredo quando a UI manda a máscara', async () => {
    container('kuma')
    await deployed((await run$(actor('operator'), 'app.create', { spec: imageSpec() })).deploymentId)
    const before = parseEnvFile(readFileSync(join(root, 'kuma', '.env'), 'utf8')).get('ADMIN_PASSWORD')
    await deployed(
      (
        await run$(actor('operator'), 'app.update_env', {
          name: 'kuma',
          env: [
            { key: 'TZ', value: 'UTC' },
            { key: 'ADMIN_PASSWORD', value: MASK, secret: true },
          ],
        })
      ).deploymentId,
    )
    const after = parseEnvFile(readFileSync(join(root, 'kuma', '.env'), 'utf8'))
    expect(after.get('ADMIN_PASSWORD')).toBe(before)
    expect(after.get('TZ')).toBe('UTC')
  })

  it('remover: Admin, confirmação; sem removeData a pasta fica', async () => {
    container('kuma')
    await deployed((await run$(actor('operator'), 'app.create', { spec: imageSpec() })).deploymentId)
    await expect(executeOp(deps, actor('operator'), 'app.remove', { name: 'kuma' })).rejects.toThrow('não permite')
    const r = (await executeOp(deps, actor('admin'), 'app.remove', { name: 'kuma' })) as ConfirmationRequired
    expect(r.confirmation.summary.join(' ')).toContain('Os dados ficam')
    await approveAndExecute(deps, actor('admin'), r.confirmation.id, 'kuma')
    expect(existsSync(join(root, 'kuma', 'capataz.json'))).toBe(false)
    expect(existsSync(join(root, 'kuma', '.env'))).toBe(true)
    expect(await tracked()).toEqual(['.gitignore'])
  })
})

describe('app a partir de git', () => {
  let repo: string
  const commitFile = async (file: string, content: string) => {
    writeFileSync(join(repo, file), content)
    await run('git', ['add', '.'], { cwd: repo })
    await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', file], { cwd: repo })
    return (await run('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()
  }

  beforeEach(async () => {
    repo = join(base, 'repo')
    mkdirSync(repo)
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repo })
    await commitFile('Dockerfile', 'FROM busybox\n')
    container('api')
  })

  const gitSpec = (): AppSpec => ({
    name: 'api',
    source: { type: 'git', url: `file://${repo}`, branch: 'main', context: '.', dockerfile: 'Dockerfile', autoDeploy: false },
    env: [],
    ports: [{ container: 8000, host: 8001, bind: 'local', protocol: 'tcp' }],
    volumes: [],
  })

  it('clona, builda com a tag do commit e redeploy pega o commit novo', async () => {
    const first = (await run('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()
    const log = await deployed((await run$(actor('operator'), 'app.create', { spec: gitSpec() })).deploymentId)
    expect(log.deployment).toMatchObject({ status: 'healthy', sourceRef: first, imageTag: `capataz-api:${first.slice(0, 12)}` })
    expect(readFileSync(join(root, 'api', 'compose.yaml'), 'utf8')).toContain('127.0.0.1:8001:8000')
    expect(await tracked()).not.toContain('api/src/Dockerfile')

    const second = await commitFile('app.txt', 'v2')
    const again = await deployed((await run$(actor('operator'), 'app.deploy', { name: 'api' })).deploymentId)
    expect(again.deployment.imageTag).toBe(`capataz-api:${second.slice(0, 12)}`)
    expect(host.builds).toEqual([`capataz-api:${first.slice(0, 12)}`, `capataz-api:${second.slice(0, 12)}`])
  })

  it('deploy automático: commit novo na branch entra na fila uma vez; desligado, não', async () => {
    const svc = deps.apps!
    await deployed((await run$(actor('operator'), 'app.create', { spec: gitSpec() })).deploymentId)
    await commitFile('app.txt', 'v2')
    expect(await svc.checkAutoDeploy()).toEqual([]) // ainda desligado
    await run$(actor('operator'), 'app.set_auto_deploy', { name: 'api', enabled: true })
    expect(await svc.checkAutoDeploy()).toEqual(['api'])
    const [push] = (await run$(actor('operator'), 'app.read', { name: 'api' })).deployments as { id: string }[]
    expect(push).toMatchObject({ reason: 'push', requestedBy: 'deploy automático' })
    const log = await deployed(push!.id)
    expect(log.deployment.status).toBe('healthy')
    expect(await svc.checkAutoDeploy()).toEqual([]) // mesmo commit: nada
    await expect(run$(actor('viewer'), 'app.set_auto_deploy', { name: 'api', enabled: false })).rejects.toThrow()
  })

  it('build quebrado não troca a versão que está rodando', async () => {
    await deployed((await run$(actor('operator'), 'app.create', { spec: gitSpec() })).deploymentId)
    const composeBefore = readFileSync(join(root, 'api', 'compose.yaml'), 'utf8')
    const commitsBefore = (await run('git', ['rev-list', '--count', 'HEAD'], { cwd: root })).stdout.trim()
    await commitFile('app.txt', 'quebrado')
    host.failNextBuild = 'RUN npm ci: exit code 1'
    const log = await deployed((await run$(actor('operator'), 'app.deploy', { name: 'api' })).deploymentId)
    expect(log.deployment).toMatchObject({ status: 'failed', error: 'RUN npm ci: exit code 1' })
    expect(readFileSync(join(root, 'api', 'compose.yaml'), 'utf8')).toBe(composeBefore)
    expect((await run('git', ['rev-list', '--count', 'HEAD'], { cwd: root })).stdout.trim()).toBe(commitsBefore)
  })

  it('URLs que viram opção do git ou têm caracteres estranhos são recusadas', () => {
    expect(() => classifyGitUrl('--upload-pack=touch /tmp/x')).toThrow()
    expect(() => classifyGitUrl('https://github.com/a/b;rm -rf /')).toThrow()
    expect(() => classifyGitUrl('file:///tmp/repo')).toThrow()
    expect(classifyGitUrl('git@github.com:lucca/app.git')).toBe('ssh')
    expect(classifyGitUrl('https://github.com/lucca/app')).toBe('https')
  })

  it('gera deploy key ed25519 e só mostra a pública', async () => {
    const { publicKey } = await run$(actor('operator'), 'app.deploy_key', { name: 'api' })
    expect(publicKey).toMatch(/^ssh-ed25519 \S+ capataz-api$/)
    expect(JSON.stringify(await run$(actor('operator'), 'app.deploy_key', { name: 'api' }))).not.toContain('PRIVATE')
  })
})

describe('app a partir de upload', () => {
  const pack = async (files: Record<string, string>, extra?: (dir: string) => void) => {
    const dir = mkdtempSync(join(base, 'pkg-'))
    for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, f), c)
    extra?.(dir)
    const id = crypto.randomUUID()
    const out = apps.uploadPath(id)
    mkdirSync(join(base, 'data', 'uploads'), { recursive: true })
    await run('tar', ['-czf', out, '-C', dir, '.'])
    apps.registerUpload(id, 2, 1)
    return id
  }
  const uploadSpec = (uploadId: string): AppSpec => ({
    name: 'site',
    source: { type: 'upload', uploadId, context: '.', dockerfile: 'Dockerfile' },
    env: [],
    ports: [],
    volumes: [],
  })

  it('extrai e builda', async () => {
    container('site')
    const id = await pack({ Dockerfile: 'FROM nginx\n', 'index.html': 'oi' })
    const log = await deployed((await run$(actor('operator'), 'app.create', { spec: uploadSpec(id) })).deploymentId)
    expect(log.deployment.status).toBe('healthy')
    expect(readFileSync(join(root, 'site', 'src', 'index.html'), 'utf8')).toBe('oi')
  })

  it('pacote com link simbólico é recusado', async () => {
    const id = await pack({ Dockerfile: 'FROM nginx\n' }, (dir) => symlinkSync('/etc/passwd', join(dir, 'senhas')))
    const log = await deployed((await run$(actor('operator'), 'app.create', { spec: uploadSpec(id) })).deploymentId)
    expect(log.deployment).toMatchObject({ status: 'failed', error: expect.stringContaining('links') })
  })

  it('upload de outro usuário não pode ser usado', async () => {
    const id = await pack({ Dockerfile: 'FROM nginx\n' })
    await expect(run$(actor('admin'), 'app.create', { spec: uploadSpec(id) })).rejects.toThrow('outro usuário')
  })
})

describe('compose gerado e .env', () => {
  it('.env sobrevive a aspas e cifrão', () => {
    const { content } = buildEnv(
      [
        { key: 'A', value: "it's $HOME", secret: false },
        { key: 'B', value: 'simples', secret: false },
      ],
      new Map(),
    )
    const parsed = parseEnvFile(content)
    expect(parsed.get('A')).toBe("it's $HOME")
    expect(parsed.get('B')).toBe('simples')
  })

  it('sem IP do Tailscale, bind "tailscale" cai para 127.0.0.1', () => {
    expect(generateCompose(imageSpec(), 'img:1', null)).toContain('127.0.0.1:3001:3001')
  })
})

describe('modelos de apps', () => {
  it('todos válidos, com tag fixa, sem 3000/8080 no host, portas sem conflito entre si, e o IP preenchido', async () => {
    const { listTemplates } = await import('../src/apps/templates.js')
    const list = listTemplates('100.64.1.2')
    expect(list.length).toBeGreaterThanOrEqual(6)
    const used = new Map<string, string>()
    for (const t of list) {
      const image = t.spec.source.type === 'image' ? t.spec.source.image : ''
      expect(image, t.id).toMatch(/:[^:/]+$/)
      expect(image, t.id).not.toMatch(/:latest$/)
      for (const p of t.spec.ports) {
        expect([3000, 8080], `${t.id}:${p.host}`).not.toContain(p.host)
        expect(p.bind, t.id).toBe('tailscale')
        const key = `${p.host}/${p.protocol}`
        expect(used.get(key), `${t.id} e ${used.get(key)} na porta ${key}`).toBeUndefined()
        used.set(key, t.id)
      }
      expect(JSON.stringify(t)).not.toContain('{{host}}')
    }
    expect(list.find((t) => t.id === 'homepage')?.spec.env[0]?.value).toBe('100.64.1.2:3010')
    expect(list.find((t) => t.id === 'vaultwarden')?.spec.env.find((e) => e.key === 'ADMIN_TOKEN')).toMatchObject({ generate: true, secret: true })
  })
})
