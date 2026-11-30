import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { AlertService } from '../src/alerts/service.js'
import { SourceManager } from '../src/apps/source.js'
import { openDb, type Db } from '../src/db.js'
import { StacksRemote } from '../src/stacks/remote.js'
import { run } from '../src/stacks/run.js'
import { StackService } from '../src/stacks/service.js'
import { FakeHost } from './fake-host.js'

const FAKE_COMPOSE = fileURLToPath(new URL('./fake-compose.mjs', import.meta.url))
let db: Db
let stacks: StackService
let bare: string
let remote: StacksRemote

const git = async (cwd: string, ...args: string[]) => {
  const r = await run('git', args, { cwd })
  if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r
}

beforeEach(async () => {
  const base = mkdtempSync(join(tmpdir(), 'capataz-remote-'))
  db = openDb(':memory:')
  const root = join(base, 'stacks')
  mkdirSync(join(root, 'jellyfin'), { recursive: true })
  writeFileSync(join(root, 'jellyfin', 'compose.yaml'), 'services:\n  app:\n    image: jellyfin/jellyfin:10.10.7\n')
  writeFileSync(join(root, 'jellyfin', '.env'), 'SEGREDO=nao-pode-sair\n')
  stacks = new StackService(root, new FakeHost(), FAKE_COMPOSE)
  await stacks.git.ensureRepo()
  await git(root, 'add', '-A')
  await git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'inicial')
  bare = join(base, 'remoto.git')
  await run('git', ['init', '-q', '--bare', bare])
  remote = new StacksRemote(db, stacks, new SourceManager(join(base, 'data'), true), `file://${bare}`, { allowFile: true })
})

describe('cópia do repo de stacks no remoto', () => {
  it('envia o HEAD, não repete sem commit novo e o .env nunca vai', async () => {
    const first = await remote.sync(1000)
    expect(first).toMatchObject({ ok: true, error: null })
    expect((await run('git', ['--git-dir', bare, 'rev-parse', 'main'])).stdout.trim()).toBe(first.sha)
    const files = (await run('git', ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'main'])).stdout
    expect(files).toContain('jellyfin/compose.yaml')
    expect(files).not.toContain('.env')
    expect((await remote.sync(2000)).at).toBe(1000) // nada novo: não empurra de novo
  })

  it('remoto que divergiu: não força, registra a falha e vira alerta; volta quando acerta', async () => {
    await remote.sync(1000)
    // alguém mexeu direto no remoto
    const other = mkdtempSync(join(tmpdir(), 'capataz-clone-'))
    await git(tmpdir(), 'clone', '-q', '-b', 'main', bare, other)
    mkdirSync(join(other, 'outro'))
    writeFileSync(join(other, 'outro', 'compose.yaml'), 'services: {}\n')
    await git(other, 'add', '-A')
    await git(other, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'fora do capataz')
    await git(other, 'push', '-q', 'origin', 'HEAD:main')
    // e o capataz commitou também
    writeFileSync(join(stacks.root, 'jellyfin', 'compose.yaml'), 'services:\n  app:\n    image: jellyfin/jellyfin:10.10.8\n')
    await git(stacks.root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'atualiza')
    const failed = await remote.sync(3000)
    expect(failed.ok).toBe(false)
    expect(failed.error).toMatch(/rejected|non-fast-forward|fetch first/)

    const alerts = new AlertService(db, new FakeHost(), { snapshot: () => ({ intervalMs: 1, samples: [] }) }, null, {
      diskPercent: 90,
      memoryPercent: 90,
      publicUrl: null,
      stacksRemote: remote,
    })
    await alerts.evaluate(4000)
    expect(alerts.info().alerts.find((a) => a.status === 'firing')?.rule).toBe('stacks_push_failed')
    expect((await alerts.fullInfo()).stacksRemote).toMatchObject({ ok: false, url: `file://${bare}` })

    // acertado o remoto (aqui: trazendo o commit de fora), o próximo envio passa e o alerta resolve
    await git(stacks.root, 'pull', '-q', '--no-rebase', '--no-edit', bare, 'main')
    expect((await remote.sync(5000)).ok).toBe(true)
    await alerts.evaluate(6000)
    expect(alerts.info().alerts.filter((a) => a.status === 'firing')).toEqual([])
  })
})
