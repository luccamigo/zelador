// Servidor para os testes de ponta a ponta (Playwright): o core de verdade, com Docker falso
// (FakeHost), `docker compose` falso, stacks num repo git temporário e uma raiz de arquivos temporária.
//   npx tsx test/e2e-server.ts   (PORT=4810, serve a UI de apps/web/dist)
import { serve } from '@hono/node-server'
import { AppSpec, CAPATAZ_VERSION } from '@capataz/shared'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AlertService } from '../src/alerts/service.js'
import { createApp } from '../src/api/app.js'
import { OsService } from '../src/os/service.js'
import { createDiag } from '../src/bootstrap.js'
import { loadConfig } from '../src/config.js'
import { openDb } from '../src/db.js'
import { FileService } from '../src/files/service.js'
import { HubService } from '../src/nodes/hub.js'
import { StackService } from '../src/stacks/service.js'
import { SnapshotService } from '../src/snapshots/service.js'
import { DiskService } from '../src/disk/service.js'
import { RouteService } from '../src/routes/service.js'
import { AutoUpdater } from '../src/updates/auto.js'
import { FakeHost } from './fake-host.js'
import { AppService } from '../src/apps/service.js'
import { SourceManager } from '../src/apps/source.js'
import { createUser } from '../src/auth/users.js'

export const E2E_SETUP_CODE = 'E2E0-0000-0001'

const base = mkdtempSync(join(tmpdir(), 'capataz-e2e-'))
const stacksDir = join(base, 'stacks')
const filesDir = join(base, 'dados')
mkdirSync(join(stacksDir, 'jellyfin'), { recursive: true })
writeFileSync(
  join(stacksDir, 'jellyfin', 'docker-compose.yml'),
  'services:\n  app:\n    image: jellyfin/jellyfin:10.10.7\n    restart: unless-stopped\n',
)
mkdirSync(join(filesDir, 'config'), { recursive: true })
writeFileSync(join(filesDir, 'config', 'app.conf'), 'porta = 8096\n')
writeFileSync(join(filesDir, 'leia-me.md'), '# Dados de teste\n')

process.env.FAKE_COMPOSE_LOG = join(base, 'compose.log')
const host = new FakeHost()
// O container do jellyfin roda a 10.10.7; o "registry" falso abaixo oferece a 10.11.2 (e uma rc, que fica de fora).
host.containers.get('jellyfin')!.image = 'jellyfin/jellyfin:10.10.7'
host.images.set('jellyfin', [{ service: 'app', ref: 'jellyfin/jellyfin:10.10.7', id: 'sha256:j1010' }])
host.digests.set('capataz:latest', { local: ['sha256:baixada'], remote: 'sha256:nova-no-registry' })
const fakeRegistry = (async (input: string | URL) => {
  const url = String(input)
  if (url.includes('jellyfin/jellyfin')) return Response.json({ results: [{ name: '10.11.2' }, { name: '10.11.3-rc1' }, { name: '10.10.7' }], next: null })
  return new Response('', { status: 404 })
}) as unknown as typeof fetch
const backupStatusDir = join(base, 'backup-status')
mkdirSync(backupStatusDir)
writeFileSync(join(backupStatusDir, 'ok'), String(Math.floor(Date.now() / 1000) - 3600))
host.projects.push({
  project: 'jellyfin',
  configFiles: [join(stacksDir, 'jellyfin', 'docker-compose.yml')],
  workingDir: join(stacksDir, 'jellyfin'),
  protected: false,
  running: 1,
  total: 1,
  services: ['app'],
})

const db = openDb(':memory:')
const stacks = new StackService(stacksDir, host, fileURLToPath(new URL('./fake-compose.mjs', import.meta.url)))
await stacks.git.ensureRepo()
const apps = new AppService(db, stacks, host, new SourceManager(join(base, 'data'), true), {
  dataDir: join(base, 'data'), tailscaleIp: null, healthTimeoutMs: 5_000, healthPollMs: 200,
})
if (process.env.CAPATAZ_LOCAL_PREVIEW === '1') {
  await createUser(db, { username:'admin-local', password:'zelador-local-12345', role:'admin' })
  for (const name of ['estante','galeria','notas','oficina']) {
    host.containers.set(`${name}-app-1`, { name:`${name}-app-1`, stack:name, running:true, protected:false, image:`exemplo/${name}:1.0` })
    await apps.create(AppSpec.parse({name,source:{type:'image',image:`exemplo/${name}:1.0`}}), 'dados de teste', 1)
  }
  await apps.idle()
  host.containers.get('oficina-app-1')!.health='unhealthy'
  host.containers.get('notas-app-1')!.running=false
  console.log('Zelador LOCAL: dados fictícios, Docker simulado, SQLite em memória. Nenhuma conexão com o laboratório.')
}
const files = new FileService(db, [{ id: 'dados', label: 'Dados', path: filesDir, mode: 'rw' }], host, stacks)
const metrics = {
  snapshot: () => ({
    intervalMs: 10_000,
    samples: [{ ts: Date.now(), cpuPercent: 12, memUsedBytes: 3e9, memTotalBytes: 8e9, load1: 0.4, disks: [{ label: 'Sistema', usedBytes: 40e9, totalBytes: 400e9 }] }],
  }),
}
const alerts = new AlertService(db, host, metrics, null, { diskPercent: 90, memoryPercent: 92, publicUrl: null, backupStatusDir, stacks, fetchImpl: fakeRegistry })
alerts.start(2_000) // avaliação rápida, para os testes verem os alertas aparecerem
const hub = new HubService(db, {
  hubName: 'e2e',
  version: CAPATAZ_VERSION,
  local: async () => ({ name: 'fake', version: CAPATAZ_VERSION, containersRunning: 2, containersTotal: 3, firingAlerts: 0 }),
})
const port = Number(process.env.PORT ?? 4810)
const config = {
  ...loadConfig({}),
  dataDir: join(base, 'data'),
  webDist: fileURLToPath(new URL('../../web/dist', import.meta.url)),
  publicUrl: `http://127.0.0.1:${port}`,
  hostRoot: true,
}
// Bloco 6: cópia dos dados (pasta do stack de verdade, tar de verdade), espaço, endereços HTTPS e madrugada.
mkdirSync(join(stacksDir, 'jellyfin', 'config'), { recursive: true })
writeFileSync(join(stacksDir, 'jellyfin', 'config', 'library.db'), 'banco do jellyfin')
const midia = join(base, 'midia')
mkdirSync(midia)
writeFileSync(join(midia, 'filme.mkv'), Buffer.alloc(200_000))
host.mountList.push(
  { container: 'jellyfin', running: true, source: join(stacksDir, 'jellyfin', 'config'), destination: '/config', type: 'bind', stack: 'jellyfin' },
  { container: 'jellyfin', running: true, source: midia, destination: '/media', type: 'bind', stack: 'jellyfin' },
)
host.imageList.push(
  { id: 'sha256:j1010', tags: ['jellyfin/jellyfin:10.10.7'], sizeBytes: 900_000_000, createdAt: 0, containers: 1 },
  { id: 'sha256:01d0000000aa', tags: ['jellyfin/jellyfin:10.9.0'], sizeBytes: 800_000_000, createdAt: 0, containers: 0 },
)
stacks.healthTimeoutMs = 5_000
stacks.healthPollMs = 200
const snapshotsDir = join(base, 'copias')
mkdirSync(snapshotsDir)
const snapshots = new SnapshotService(host, stacks, snapshotsDir, { maxBytes: 5e9 })
const disk = new DiskService(db, host, stacks)
const caddyDir = join(base, 'caddy-apps')
mkdirSync(caddyDir)
const routes = new RouteService(
  stacks,
  host,
  { domain: '100-64-0-10.sslip.io', appsDir: caddyDir, caddyContainer: 'capataz-caddy-1', upstreamHost: '100.64.0.10', httpsPort: 443 },
  async (_h, port) => port !== 10300, // 10300 "só em 127.0.0.1": para o teste do erro
)
const auto = new AutoUpdater(db, { db, host, stacks, apps, files, alerts, snapshots, disk, routes }, alerts, { hour: 4, timeZone: 'America/Sao_Paulo' })

const os = new OsService(host, db)
const diag = createDiag(host, db, os, () => alerts.backupStatus())

const { app, injectWebSocket } = createApp({
  db,
  host,
  os,
  diag,
  stacks,
  apps,
  files,
  alerts,
  hub,
  snapshots,
  disk,
  routes,
  auto,
  config,
  metrics,
  setup: { code: E2E_SETUP_CODE },
})
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => console.log(`e2e em http://127.0.0.1:${port} (${base})`))
injectWebSocket(server)
