import { CSRF_HEADER } from '@capataz/shared'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/api/app.js'
import { loadConfig } from '../src/config.js'
import { parseListing } from '../src/containers/fs.js'
import { openDb } from '../src/db.js'
import { FakeHost } from './fake-host.js'

const PASSWORD = 'senha-de-teste-longa'

async function setup() {
  const db = openDb(':memory:')
  const host = new FakeHost()
  const { app } = createApp({
    db,
    host,
    stacks: null,
    apps: null,
    config: { ...loadConfig({}), dataDir: '/tmp/capataz-test' },
    metrics: { snapshot: () => ({ intervalMs: 10_000, samples: [] }) },
    setup: { code: 'ABCD' },
  })
  const clients = new Map<string, string>()
  const req = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', host: 'p', [CSRF_HEADER]: '1', cookie: clients.get(who) ?? '' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const sc = res.headers.get('set-cookie')
    if (sc) clients.set(who, sc.split(';')[0]!)
    const text = await res.text()
    return { status: res.status, text, json: (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : null, headers: res.headers }
  }
  await req('admin', 'POST', '/api/setup', { code: 'ABCD', username: 'admin', password: PASSWORD })
  await req('admin', 'POST', '/api/users', { username: 'leitor', password: PASSWORD, role: 'viewer' })
  await req('leitor', 'POST', '/api/auth/login', { username: 'leitor', password: PASSWORD })
  return { db, host, req }
}

describe('arquivos dentro do container', () => {
  it('lista pastas primeiro, lê texto, marca binário e baixa', async () => {
    const { req } = await setup()
    const root = await req('admin', 'POST', '/api/ops/container.fs_list', { ref: 'jellyfin' })
    expect(root.json.entries.map((e: { name: string; type: string }) => `${e.type}:${e.name}`)).toEqual(['dir:bin', 'dir:config'])
    const conf = await req('admin', 'POST', '/api/ops/container.fs_list', { ref: 'jellyfin', path: '/config/' })
    expect(conf.json.path).toBe('/config')
    expect(conf.json.entries.map((e: { name: string }) => e.name)).toEqual(['app.yaml', 'com|barra.txt'])

    const txt = await req('admin', 'POST', '/api/ops/container.fs_read', { ref: 'jellyfin', path: '/config/app.yaml' })
    expect(txt.json).toMatchObject({ content: 'porta: 8096\n', binary: false, size: 12 })
    const bin = await req('admin', 'POST', '/api/ops/container.fs_read', { ref: 'jellyfin', path: '/bin/programa' })
    expect(bin.json).toMatchObject({ binary: true, content: null })

    const dl = await req('admin', 'GET', '/api/containers/jellyfin/fs/download?path=/config/app.yaml')
    expect(dl.text).toBe('porta: 8096\n')
    expect(dl.headers.get('content-disposition')).toContain('app.yaml')
  })

  it('caminho com "..", container protegido, Leitor e imagem sem shell', async () => {
    const { req, host } = await setup()
    expect((await req('admin', 'POST', '/api/ops/container.fs_list', { ref: 'jellyfin', path: '/config/../etc' })).status).toBe(400)
    expect((await req('admin', 'GET', '/api/containers/jellyfin/fs/download?path=/config/../etc/shadow')).status).toBe(400)
    expect((await req('admin', 'POST', '/api/ops/container.fs_list', { ref: 'capataz' })).status).toBe(403)
    expect((await req('admin', 'GET', '/api/containers/capataz/fs/download?path=/config/app.yaml')).status).toBe(403)
    expect((await req('leitor', 'POST', '/api/ops/container.fs_list', { ref: 'jellyfin' })).status).toBe(403)
    expect((await req('admin', 'POST', '/api/ops/container.fs_list', { ref: 'jellyfin', path: '/nao-existe' })).status).toBe(404)
    host.noShell.add('jellyfin')
    const noShell = await req('admin', 'POST', '/api/ops/container.fs_list', { ref: 'jellyfin' })
    expect(noShell.status).toBe(409)
    expect(noShell.json.error).toMatch(/não tem shell/)
    expect((await req('admin', 'POST', '/api/ops/container.fs_list', { ref: 'parado' })).json.error).toMatch(/parado/)
  })

  it('a saída do stat aceita | no nome e ignora linhas quebradas', () => {
    expect(parseListing('regular file|3|1700000000|-rw-r--r--|root|a|b\nlixo\nsymbolic link|7|1|lrwxrwxrwx|root|atalho\n')).toEqual([
      { name: 'a|b', type: 'file', size: 3, mtime: 1_700_000_000_000, mode: '-rw-r--r--', owner: 'root' },
      { name: 'atalho', type: 'link', size: 7, mtime: 1000, mode: 'lrwxrwxrwx', owner: 'root' },
    ])
  })
})
