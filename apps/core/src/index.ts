import { serve } from '@hono/node-server'
import { randomBytes } from 'node:crypto'
import { createApp, type SetupState } from './api/app.js'
import { purgeExpiredSessions } from './auth/sessions.js'
import { countUsers } from './auth/users.js'
import { createDeps } from './bootstrap.js'
import { loadConfig } from './config.js'
import { AlertService, TelegramNotifier } from './alerts/service.js'
import { HostMetricsCollector } from './metrics.js'
import { HubService } from './nodes/hub.js'
import { scheduleSnapshots } from './backup.js'
import { purgeOld } from './retention.js'
import { MetricsHistory } from './metrics-history.js'
import { AutoUpdater } from './updates/auto.js'
import { CAPATAZ_VERSION } from '@capataz/shared'

const config = loadConfig()
const { db, host, stacks, apps, files, stacksRemote, snapshots, disk, routes, hostFs, os, diag } = createDeps(config)
// Endereços HTTPS: garante que o arquivo do Caddy reflete o que está nos stacks (ex.: depois de um restore).
routes?.apply().catch((err) => console.warn('endereços HTTPS:', err.message))
if (stacks) await stacks.git.ensureRepo().catch((err) => console.warn('repo de stacks:', err.message))

// Sem nenhum usuário, o primeiro Admin só é criado com este código, que aparece apenas no log do container.
// Assim, quem chegar primeiro no painel pela rede não vira dono dele.
const setup: SetupState = { code: null }
if (countUsers(db) === 0) {
  setup.code = randomBytes(6).toString('hex').toUpperCase().match(/.{4}/g)!.join('-')
  console.log('')
  console.log('┌─────────────────────────────────────────────┐')
  console.log('│  Capataz: primeiro acesso                   │')
  console.log(`│  Código de configuração: ${setup.code.padEnd(19)}│`)
  console.log('│  Abra o painel e crie o usuário Admin.      │')
  console.log('└─────────────────────────────────────────────┘')
  console.log('')
}

const history = new MetricsHistory(db)
// Auxiliares que ficaram para trás numa queda do core (cópias, terminal do servidor): só os do Capataz, pelo rótulo.
host.cleanupTasks().then((n) => n && console.log(`removidos ${n} auxiliar(es) que tinham ficado para trás`), () => {})

const metrics = new HostMetricsCollector(config.procPath, config.disks, (s) => history.add(s))
await metrics.start()

const notifier = config.telegram ? new TelegramNotifier(config.telegram.token, config.telegram.chatIds) : null
const alerts = new AlertService(db, host, metrics, notifier, {
  diskPercent: config.alertDiskPercent,
  memoryPercent: config.alertMemoryPercent,
  publicUrl: config.publicUrl,
  backupStatusDir: config.backupStatusDir,
  backupMaxAgeHours: config.backupMaxAgeHours,
  stacksRemote,
  stacks,
  os,
})
alerts.start()
os?.start()
stacksRemote?.start()
apps?.startAutoDeploy()

// Atualização automática de madrugada: as mesmas operações do painel, como o ator "atualização automática".
const auto = stacks
  ? new AutoUpdater(db, { db, host, stacks, apps, files, alerts, snapshots, disk, tailscaleIp: config.tailscaleIp }, alerts, {
      hour: config.autoUpdateHour,
      timeZone: config.timeZone,
    })
  : null
auto?.start()

// Painel de vários servidores: sem nós pareados, só mostra este.
const hub = new HubService(db, {
  hubName: await host.info().then((i) => i.hostname, () => host.id),
  version: CAPATAZ_VERSION,
  local: async () => {
    const list = await host.listContainers(true)
    const info = await host.info().catch(() => null)
    return {
      name: info?.hostname ?? host.id,
      version: CAPATAZ_VERSION,
      containersRunning: list.filter((c) => c.state === 'running').length,
      containersTotal: list.length,
      firingAlerts: alerts.info().alerts.filter((a) => a.status === 'firing').length,
    }
  },
})
hub.start()
const stopSnapshots = scheduleSnapshots(db, config.dataDir)

const { app, injectWebSocket } = createApp({ db, host, stacks, apps, files, alerts, hub, history, snapshots, auto, disk, routes, hostFs, os, diag, config, metrics, setup })
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(
    `capataz em http://${info.address}:${info.port} · docker: ${process.env.DOCKER_HOST ?? 'socket local'} · web: ${config.webDist ?? 'dev (Vite)'}`,
  )
})
injectWebSocket(server)

const housekeeping = () => {
  purgeExpiredSessions(db)
  void files?.purgeExpired()
  apps?.purgeUploads()
  purgeOld(db, config.dataDir, { auditDays: config.auditRetentionDays, terminalDays: config.terminalRetentionDays }).catch((err) =>
    console.warn('limpeza por idade:', err.message),
  )
}
housekeeping()
setInterval(housekeeping, 60 * 60 * 1000).unref()

const shutdown = () => {
  metrics.stop()
  history.flush()
  alerts.stop()
  hub.stop()
  stacksRemote?.stop()
  apps?.stopAutoDeploy()
  auto?.stop()
  stopSnapshots()
  server.close(() => {
    db.close()
    process.exit(0)
  })
  setTimeout(() => process.exit(0), 5000).unref()
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
