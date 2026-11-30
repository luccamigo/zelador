import { ALL_HOSTS, CSRF_HEADER, type ConfirmationRequired, type Role } from '@capataz/shared'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/api/app.js'
import { createSession } from '../src/auth/sessions.js'
import { createUser } from '../src/auth/users.js'
import { loadConfig, parseFileRoots } from '../src/config.js'
import { openDb, type Db } from '../src/db.js'
import { FileService } from '../src/files/service.js'
import { approveAndExecute, executeOp, type ExecDeps } from '../src/ops/execute.js'
import type { Actor } from '../src/ops/policy.js'
import { run } from '../src/stacks/run.js'
import { StackService } from '../src/stacks/service.js'
import { FakeHost } from './fake-host.js'

const actor = (role: Role): Actor => ({
  userId: role === 'admin' ? 1 : 2,
  username: role,
  bindings: [{ hostId: ALL_HOSTS, role }],
  channel: 'ui',
})

let base: string
let host: FakeHost
let db: Db
let deps: ExecDeps
let files: FileService

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'capataz-files-'))
  for (const d of ['dados/midia', 'dados/app/config', 'stacks/jellyfin', 'ro', 'admin']) mkdirSync(join(base, d), { recursive: true })
  writeFileSync(join(base, 'dados', 'leia.txt'), 'olá')
  writeFileSync(join(base, 'dados', 'foto.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))
  writeFileSync(join(base, 'dados', 'app', 'config', 'app.db'), 'sqlite')
  writeFileSync(join(base, 'stacks', 'jellyfin', 'docker-compose.yml'), 'services: {}\n')
  writeFileSync(join(base, 'dados', 'evil.svg'), '<svg onload="alert(1)"><script>alert(2)</script></svg>')
  symlinkSync('/etc', join(base, 'dados', 'fuga'))
  symlinkSync(join(base, 'dados', 'midia'), join(base, 'dados', 'atalho'))
  host = new FakeHost()
  host.mountList.push({ container: 'app', running: true, source: join(base, 'dados', 'app', 'config'), destination: '/config' })
  db = openDb(':memory:')
  const stacks = new StackService(join(base, 'stacks'), host, 'false')
  const roots = parseFileRoots(
    `Dados=${base}/dados:rw,Stacks=${base}/stacks:rw,Somente=${base}/ro:ro,Restrito=${base}/admin:admin`,
  )
  files = new FileService(db, roots, host, stacks)
  deps = { db, host, stacks, apps: null, files }
})

const op = async (role: Role, name: string, input: unknown) => {
  const r = await executeOp(deps, actor(role), name, input)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (r.status === 'done' ? r.result : r) as any
}

describe('navegação e leitura', () => {
  it('Leitor não vê arquivos; Operador vê as raízes com o que pode escrever', async () => {
    await expect(op('viewer', 'files.roots', {})).rejects.toThrow('Leitor')
    const roots = await op('operator', 'files.roots', {})
    expect(roots.map((r: { id: string; writable: boolean }) => `${r.id}:${r.writable}`)).toEqual([
      'dados:true',
      'stacks:true',
      'somente:false',
      'restrito:false',
    ])
  })

  it('lista com tipos, marca link que sai da raiz e mostra quem usa a pasta', async () => {
    const l = await op('operator', 'files.list', { root: 'dados', path: '' })
    const byName = Object.fromEntries(l.entries.map((e: { name: string }) => [e.name, e]))
    expect(byName.fuga).toMatchObject({ type: 'symlink', outside: true })
    expect(byName.atalho).toMatchObject({ type: 'dir', outside: false })
    const app = await op('operator', 'files.list', { root: 'dados', path: 'app/config' })
    expect(app.usedBy).toEqual([{ container: 'app', running: true, destination: '/config' }])
  })

  it('não sai da raiz nem por ../ nem por link', async () => {
    await expect(op('operator', 'files.list', { root: 'dados', path: '../..' })).rejects.toThrow('caminho inválido')
    await expect(op('operator', 'files.list', { root: 'dados', path: 'fuga' })).rejects.toThrow('fora da raiz')
    await expect(op('operator', 'files.read', { root: 'dados', path: 'fuga/passwd' })).rejects.toThrow('fora da raiz')
  })

  it('texto vem com etag; binário vem sem conteúdo', async () => {
    expect(await op('operator', 'files.read', { root: 'dados', path: 'leia.txt' })).toMatchObject({
      content: 'olá',
      binary: false,
      etag: expect.stringMatching(/^\d+-\d+$/),
    })
    expect(await op('operator', 'files.read', { root: 'dados', path: 'foto.png' })).toMatchObject({ binary: true, content: '' })
  })
})

describe('escrita', () => {
  it('salvar detecta conflito pelo etag', async () => {
    const { etag } = await op('operator', 'files.read', { root: 'dados', path: 'leia.txt' })
    await op('operator', 'files.write', { root: 'dados', path: 'leia.txt', content: 'novo', etag })
    await expect(op('operator', 'files.write', { root: 'dados', path: 'leia.txt', content: 'velho', etag })).rejects.toThrow(
      'mudou',
    )
    expect(readFileSync(join(base, 'dados', 'leia.txt'), 'utf8')).toBe('novo')
  })

  it('banco em uso por container rodando não é editado', async () => {
    await expect(op('operator', 'files.write', { root: 'dados', path: 'app/config/app.db', content: 'x' })).rejects.toThrow(
      'em uso por app',
    )
    await expect(op('operator', 'files.trash', { root: 'dados', paths: ['app/config/app.db'] })).rejects.toThrow('em uso')
  })

  it('raiz somente leitura e raiz só-Admin', async () => {
    await expect(op('admin', 'files.mkdir', { root: 'somente', path: 'x' })).rejects.toThrow('somente leitura')
    await expect(op('operator', 'files.mkdir', { root: 'restrito', path: 'x' })).rejects.toThrow('só Admin')
    await op('admin', 'files.mkdir', { root: 'restrito', path: 'x' })
    expect(existsSync(join(base, 'admin', 'x'))).toBe(true)
  })

  it('mover/copiar: sem sobrescrever e sem pôr pasta dentro dela mesma', async () => {
    await op('operator', 'files.copy', { root: 'dados', from: 'leia.txt', to: 'midia/copia.txt' })
    await expect(op('operator', 'files.move', { root: 'dados', from: 'leia.txt', to: 'midia/copia.txt' })).rejects.toThrow(
      'já existe',
    )
    await expect(op('operator', 'files.move', { root: 'dados', from: 'midia', to: 'midia/dentro' })).rejects.toThrow(
      'dentro dela mesma',
    )
    await expect(op('operator', 'files.move', { root: 'dados', from: 'leia.txt', to: 'fuga/leia.txt' })).rejects.toThrow(
      'fora da raiz',
    )
  })

  it('compose, capataz.json, lock e .env de um stack só pelo editor; a pasta do stack não se move', async () => {
    writeFileSync(join(base, 'stacks', 'jellyfin', 'capataz.json'), '{"project":"jellyfin"}')
    const evil = 'services:\n  a:\n    image: alpine\n    privileged: true\n    volumes: ["/:/host"]\n'
    for (const path of ['jellyfin/docker-compose.yml', 'jellyfin/capataz.json', 'jellyfin/capataz.lock.json', 'jellyfin/.env', 'jellyfin/compose.yaml']) {
      await expect(op('operator', 'files.write', { root: 'stacks', path, content: evil })).rejects.toThrow(/só muda pelo editor/)
    }
    await expect(op('admin', 'files.write', { root: 'stacks', path: 'jellyfin/docker-compose.yml', content: evil })).rejects.toThrow(/editor/)
    await expect(op('operator', 'files.move', { root: 'stacks', from: 'jellyfin', to: 'outro' })).rejects.toThrow(/pasta de um stack/)
    await expect(op('operator', 'files.trash', { root: 'stacks', paths: ['jellyfin/docker-compose.yml'] })).rejects.toThrow(/editor/)
    await expect(op('operator', 'files.copy', { root: 'dados', from: 'leia.txt', to: 'leia2.txt' })).resolves.toBeTruthy()
    // dados do app dentro do stack continuam editáveis
    mkdirSync(join(base, 'stacks', 'jellyfin', 'config'))
    await op('operator', 'files.write', { root: 'stacks', path: 'jellyfin/config/app.yaml', content: 'x: 1\n' })
    expect(readFileSync(join(base, 'stacks', 'jellyfin', 'docker-compose.yml'), 'utf8')).toBe('services: {}\n')
  })

  it('nada de .git pelo explorador, em nenhum nível (config do git roda comandos)', async () => {
    await files.list('stacks', '') // cria nada; só garante a raiz
    mkdirSync(join(base, 'stacks', '.git'), { recursive: true })
    writeFileSync(join(base, 'stacks', '.git', 'config'), '[core]\n')
    await expect(op('operator', 'files.write', { root: 'stacks', path: '.git/config', content: '[core]\n\tfsmonitor = touch /tmp/x\n' })).rejects.toThrow(/git/)
    await expect(op('operator', 'files.read', { root: 'stacks', path: '.git/config' })).rejects.toThrow(/git/)
    await expect(op('operator', 'files.write', { root: 'dados', path: 'app/.gitattributes', content: '* filter=x' })).rejects.toThrow(/git/)
    await expect(op('operator', 'files.mkdir', { root: 'dados', path: 'app/.git' })).rejects.toThrow(/git/)
  })

  it('pastas do Capataz (cópias de dados) não abrem mesmo dentro de uma raiz', async () => {
    mkdirSync(join(base, 'dados', 'backups', 'copias', 'jellyfin', 'x1'), { recursive: true })
    writeFileSync(join(base, 'dados', 'backups', 'copias', 'jellyfin', 'x1', 'manifest.json'), '{}')
    const guarded = new FileService(db, parseFileRoots(`Dados=${base}/dados:rw`), host, null, [join(base, 'dados', 'backups', 'copias')])
    deps = { ...deps, files: guarded }
    await expect(op('operator', 'files.write', { root: 'dados', path: 'backups/copias/jellyfin/x1/manifest.json', content: '{}' })).rejects.toThrow(/do Capataz/)
    await expect(op('operator', 'files.list', { root: 'dados', path: 'backups/copias' })).rejects.toThrow(/do Capataz/)
    await expect(op('operator', 'files.trash', { root: 'dados', paths: ['backups/copias'] })).rejects.toThrow(/do Capataz/)
    expect((await op('operator', 'files.list', { root: 'dados', path: 'backups' })).entries.map((e: { name: string }) => e.name)).toContain('copias')
  })
})

describe('lixeira', () => {
  it('apagar move para a lixeira; restaurar devolve; esvaziar exige Admin e confirmação', async () => {
    await op('operator', 'files.trash', { root: 'dados', paths: ['leia.txt', 'midia'] })
    expect(existsSync(join(base, 'dados', 'leia.txt'))).toBe(false)
    const listing = await op('operator', 'files.list', { root: 'dados', path: '' })
    expect(listing.entries.map((e: { name: string }) => e.name)).not.toContain('.capataz-trash')
    const items = await op('operator', 'files.trash_list', { root: 'dados' })
    expect(items.map((i: { originalPath: string }) => i.originalPath).sort()).toEqual(['leia.txt', 'midia'])

    await op('operator', 'files.restore', { id: items.find((i: { originalPath: string }) => i.originalPath === 'leia.txt').id })
    expect(readFileSync(join(base, 'dados', 'leia.txt'), 'utf8')).toBe('olá')

    await expect(op('operator', 'files.trash_empty', { root: 'dados' })).rejects.toThrow('não permite')
    const r = (await op('admin', 'files.trash_empty', { root: 'dados' })) as ConfirmationRequired
    expect(r.confirmation.typeToConfirm).toBe('esvaziar')
    expect(await approveAndExecute(deps, actor('admin'), r.confirmation.id, 'esvaziar')).toMatchObject({ removed: 1 })
    expect(await op('operator', 'files.trash_list', { root: 'dados' })).toEqual([])
  })

  it('limpeza automática só leva o que expirou', async () => {
    await files.trash('dados', ['leia.txt'], ['files.write'], 'x', Date.now() - 8 * 86_400_000)
    await files.trash('dados', ['foto.png'], ['files.write'], 'x')
    await files.purgeExpired()
    expect(files.trashList('dados').map((i) => i.originalPath)).toEqual(['foto.png'])
  })
})

describe('rotas HTTP de arquivos', () => {
  const app = async () => {
    const user = await createUser(db, { username: 'op', password: 'senha-muito-longa', role: 'operator' })
    const cookie = `capataz_session=${createSession(db, user.id, null)}`
    const { app } = createApp({
      db,
      host,
      stacks: null,
      apps: null,
      files,
      config: { ...loadConfig({}), dataDir: base },
      metrics: { snapshot: () => ({ intervalMs: 1, samples: [] }) },
      setup: { code: null },
    })
    const req = (path: string, init: RequestInit = {}) =>
      app.request(path, { ...init, headers: { cookie, host: 'p.local', ...(init.headers ?? {}) } })
    return req
  }

  it('SVG/HTML saem como texto, com CSP sandbox; Range funciona', async () => {
    const req = await app()
    const svg = await req('/api/files/raw?root=dados&path=evil.svg')
    expect(svg.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(svg.headers.get('content-security-policy')).toMatch(/^sandbox/)
    expect(svg.headers.get('x-content-type-options')).toBe('nosniff')
    const png = await req('/api/files/raw?root=dados&path=foto.png', { headers: { range: 'bytes=0-3' } })
    expect(png.status).toBe(206)
    expect(png.headers.get('content-range')).toBe('bytes 0-3/8')
    expect(Buffer.from(await png.arrayBuffer())).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  })

  it('download vai para a auditoria; pasta vem como tar.gz', async () => {
    const req = await app()
    const file = await req('/api/files/download?root=dados&path=leia.txt')
    expect(file.headers.get('content-disposition')).toContain('attachment')
    expect(await file.text()).toBe('olá')
    const dir = await req('/api/files/download?root=dados&path=midia')
    expect(dir.headers.get('content-type')).toBe('application/gzip')
    const events = db.prepare("select target from audit_events where operation = 'files.download'").all()
    expect(events).toEqual([{ target: 'Dados:/leia.txt' }, { target: 'Dados:/midia' }])
  })

  it('upload cria o arquivo, recusa nome repetido e nome com barra', async () => {
    const req = await app()
    const post = (name: string) =>
      req(`/api/files/upload?root=dados&dir=midia&name=${encodeURIComponent(name)}`, {
        method: 'POST',
        body: 'conteúdo',
        headers: { [CSRF_HEADER]: '1', 'content-length': String(Buffer.byteLength('conteúdo')) },
      })
    expect((await post('novo.txt')).status).toBe(201)
    expect(readFileSync(join(base, 'dados', 'midia', 'novo.txt'), 'utf8')).toBe('conteúdo')
    expect((await post('novo.txt')).status).toBe(409)
    expect((await post('../../fora.txt')).status).toBe(400)
    expect(existsSync(join(base, 'fora.txt'))).toBe(false)
  })
})
