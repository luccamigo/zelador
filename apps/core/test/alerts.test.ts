import type { HostMetricsSample } from '@capataz/shared'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { AlertService, TelegramNotifier, type Notifier } from '../src/alerts/service.js'
import { openDb, type Db } from '../src/db.js'
import { FakeHost } from './fake-host.js'

class FakeNotifier implements Notifier {
  readonly sent: string[] = []
  async send(text: string) {
    this.sent.push(text)
    return true
  }
}

const GB = 1e9
const sample = (diskUsed: number, memPct = 50): HostMetricsSample => ({
  ts: 0,
  cpuPercent: 1,
  memUsedBytes: memPct,
  memTotalBytes: 100,
  load1: 0,
  disks: [{ label: 'Dados', usedBytes: diskUsed * GB, totalBytes: 100 * GB }],
})

let db: Db
let host: FakeHost
let notifier: FakeNotifier
let samples: HostMetricsSample[]
let alerts: AlertService
const T0 = new Date(2026, 10, 4, 12, 0).getTime() // quarta-feira

beforeEach(() => {
  db = openDb(':memory:')
  host = new FakeHost()
  notifier = new FakeNotifier()
  samples = [sample(50)]
  alerts = new AlertService(db, host, { snapshot: () => ({ intervalMs: 10_000, samples }) }, notifier, {
    diskPercent: 90,
    memoryPercent: 90,
    publicUrl: 'https://painel',
    repeatMs: 3_600_000,
  })
})

const firing = () => alerts.info().alerts.filter((a) => a.status === 'firing').map((a) => `${a.rule}:${a.target}`)

describe('alertas', () => {
  it('unhealthy: dispara uma vez, repete depois do intervalo e avisa quando resolve', async () => {
    host.containers.get('jellyfin')!.health = 'unhealthy'
    await alerts.evaluate(T0)
    await alerts.evaluate(T0 + 60_000)
    expect(firing()).toEqual(['container_unhealthy:jellyfin'])
    expect(notifier.sent).toEqual(['🔴 [fake] jellyfin está unhealthy\nhttps://painel/containers/jellyfin'])

    await alerts.evaluate(T0 + 3_600_001)
    expect(notifier.sent.at(-1)).toMatch(/^⏳ \[fake\] ainda: jellyfin está unhealthy/)

    host.containers.get('jellyfin')!.health = 'healthy'
    await alerts.evaluate(T0 + 3_700_000)
    expect(firing()).toEqual([])
    expect(notifier.sent.at(-1)).toBe('✅ [fake] resolvido: jellyfin está unhealthy')
  })

  it('container que morre fica alertado até voltar; parada limpa (exit 0) não alerta', async () => {
    await alerts.evaluate(T0)
    const c = host.containers.get('jellyfin')!
    c.running = false
    c.status = 'Exited (137) 5 seconds ago'
    await alerts.evaluate(T0 + 30_000)
    await alerts.evaluate(T0 + 60_000)
    expect(firing()).toEqual(['container_died:jellyfin'])
    c.running = true
    c.status = 'Up 2 seconds'
    await alerts.evaluate(T0 + 90_000)
    expect(firing()).toEqual([])

    const ok = host.containers.get('capataz')!
    ok.running = false
    ok.status = 'Exited (0) 1 second ago'
    await alerts.evaluate(T0 + 120_000)
    expect(firing()).toEqual([])
  })

  it('disco cheio pelo limite; RAM só se ficar alta 5 amostras seguidas', async () => {
    samples = [sample(96)]
    await alerts.evaluate(T0)
    expect(alerts.info().alerts[0]).toMatchObject({ rule: 'disk_full', severity: 'critical', message: 'disco Dados com 96% usado' })
    samples = [sample(50, 95), sample(50, 95), sample(50, 95), sample(50, 95)]
    await alerts.evaluate(T0 + 1)
    expect(firing()).toEqual([])
    samples.push(sample(50, 95))
    await alerts.evaluate(T0 + 2)
    expect(firing()).toEqual(['memory_high:null'])
  })

  it('deploy que falhou alerta até um deploy bem-sucedido do mesmo app', async () => {
    const ins = db.prepare(
      "insert into deployments (id, app, status, reason, requested_by, started_at, finished_at, error) values (?, 'site', ?, 'redeploy', 'op', ?, ?, ?)",
    )
    ins.run('a', 'failed', T0 - 1000, T0 - 500, 'RUN npm ci falhou')
    await alerts.evaluate(T0)
    expect(firing()).toEqual(['deploy_failed:site'])
    ins.run('b', 'healthy', T0 + 1000, T0 + 2000, null)
    await alerts.evaluate(T0 + 3000)
    expect(firing()).toEqual([])
  })

  it('relatório semanal: domingo depois das 10 h, uma vez só', async () => {
    const sunday = new Date(2026, 10, 8, 10, 30).getTime()
    expect(await alerts.weeklyReport(T0)).toBe(false)
    expect(await alerts.weeklyReport(sunday)).toBe(true)
    expect(await alerts.weeklyReport(sunday + 3_600_000)).toBe(false)
    expect(notifier.sent.at(-1)).toMatch(/^📋 Semana no/)
  })
})

describe('Telegram', () => {
  it('manda para cada chat autorizado, com redação', async () => {
    const calls: { url: string; body: { chat_id: string; text: string } }[] = []
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) })
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const t = new TelegramNotifier('123:abc', ['111', '222'], fake)
    expect(await t.send('deploy falhou: password=hunter2')).toBe(true)
    expect(calls.map((c) => c.body.chat_id)).toEqual(['111', '222'])
    expect(calls[0]!.url).toBe('https://api.telegram.org/bot123:abc/sendMessage')
    expect(calls[0]!.body.text).toBe('deploy falhou: password=«redacted»')
  })
})

describe('alertas da Fase 7, segunda leva', () => {
  it('servidor pareado fora do ar há mais de 2 min vira alerta crítico e resolve quando volta', async () => {
    db.prepare(
      "insert into hosts (id, name, url, ca_pem, token, status, version, last_seen, last_error, created_at) values ('nas', 'nas', 'https://nas', null, 't', 'offline', '0.7.0', ?, 'connect ECONNREFUSED', 0)",
    ).run(T0 - 60_000)
    await alerts.evaluate(T0)
    expect(firing()).toEqual([]) // 1 min: ainda pode ser um soluço
    await alerts.evaluate(T0 + 120_000)
    expect(firing()).toEqual(['host_offline:nas'])
    expect(notifier.sent.at(-1)).toMatch(/^🔴 \[fake\] servidor nas fora do ar/)
    db.prepare("update hosts set status = 'online', last_seen = ? where id = 'nas'").run(T0 + 150_000)
    await alerts.evaluate(T0 + 150_000)
    expect(firing()).toEqual([])
  })

  it('backup: atrasado, falhou, com avisos; volta ao normal com um backup ok', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'capataz-bkst-'))
    const a = new AlertService(db, host, { snapshot: () => ({ intervalMs: 10_000, samples }) }, notifier, {
      diskPercent: 90,
      memoryPercent: 90,
      publicUrl: null,
      backupStatusDir: dir,
      backupMaxAgeHours: 26,
    })
    const mark = (name: string, ms: number) => writeFileSync(join(dir, name), String(Math.floor(ms / 1000)))
    const fire = () => a.info().alerts.filter((x) => x.status === 'firing').map((x) => `${x.rule}:${x.severity}`)

    await a.evaluate(T0)
    expect(fire()).toEqual([]) // sem nenhum registro ainda: não sabe, não alerta
    mark('ok', T0 - 30 * 3_600_000)
    await a.evaluate(T0)
    expect(fire()).toEqual(['backup_late:warning'])
    mark('error', T0 - 1000)
    await a.evaluate(T0 + 1)
    expect(fire().sort()).toEqual(['backup_failed:critical', 'backup_late:warning'])
    mark('ok', T0 + 2000)
    await a.evaluate(T0 + 3000)
    expect(fire()).toEqual([])
    mark('warning', T0 + 4000)
    await a.evaluate(T0 + 5000)
    expect(fire()).toEqual(['backup_failed:warning'])
    expect(a.info().backup).toMatchObject({ lastOk: T0 + 2000, maxAgeHours: 26 })
  })

  it('imagem com versão nova: alerta informativo, sem mensagem na hora, aparece no relatório', async () => {
    host.digests.set('jellyfin:latest', { local: ['sha256:velho'], remote: 'sha256:novo' })
    host.digests.set('capataz:latest', { local: ['sha256:igual'], remote: 'sha256:igual' })
    host.digests.set('parado:latest', { local: [], remote: null }) // build local: fora
    const r = await alerts.checkImageUpdates(T0)
    expect(r.updates).toEqual([expect.objectContaining({ image: 'jellyfin:latest', containers: ['jellyfin'], digest: true, newTag: null })])
    await alerts.evaluate(T0)
    expect(firing()).toEqual(['image_update:jellyfin:latest'])
    expect(notifier.sent).toEqual([])
    expect(await alerts.weeklyReport(new Date(2026, 10, 8, 10, 30).getTime())).toBe(true)
    expect(notifier.sent.at(-1)).toContain('Imagens com versão nova: jellyfin:latest')
  })
})

describe('atualizações por serviço', () => {
  it('versão nova de tag fixa (pelo registry) e build nova de latest, com stack e serviço', async () => {
    host.containers.get('jellyfin')!.image = 'jellyfin/jellyfin:10.10.7'
    host.images.set('jellyfin', [{ service: 'app', ref: 'jellyfin/jellyfin:10.10.7', id: 'sha256:a' }])
    host.digests.set('capataz:latest', { local: ['sha256:velho'], remote: 'sha256:novo' })
    const fakeFetch = (async (input: string | URL) => {
      const url = String(input)
      if (url.includes('jellyfin/jellyfin')) return Response.json({ results: [{ name: '10.11.2' }, { name: '10.11.3-rc1' }, { name: '11.0.0' }, { name: 'latest' }], next: null })
      return new Response('', { status: 404 })
    }) as unknown as typeof fetch
    const stacks = { list: async () => [{ name: 'jellyfin-stack', project: 'jellyfin' }] } as never
    const a = new AlertService(db, host, { snapshot: () => ({ intervalMs: 10_000, samples }) }, notifier, {
      diskPercent: 90,
      memoryPercent: 90,
      publicUrl: null,
      stacks,
      fetchImpl: fakeFetch,
    })
    const r = await a.checkImageUpdates(T0)
    expect(r.updates).toEqual([
      { image: 'jellyfin/jellyfin:10.10.7', containers: ['jellyfin'], stack: 'jellyfin-stack', service: 'app', digest: false, newTag: '11.0.0', major: true, minorTag: '10.11.2' },
      { image: 'capataz:latest', containers: ['capataz'], stack: 'capataz', service: null, digest: true, newTag: null, major: false, minorTag: null },
    ].map((u) => (u.image === 'capataz:latest' ? { ...u, stack: null } : u)))
    await a.evaluate(T0)
    expect(a.info().alerts.map((x) => x.message)).toContain('jellyfin-stack/app: versão 11.0.0 disponível (hoje 10.10.7), versão maior: leia as notas antes')
  })
})

