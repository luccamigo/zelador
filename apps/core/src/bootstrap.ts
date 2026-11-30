import { LOCAL_HOST_ID } from '@capataz/shared'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from './config.js'
import { openDb } from './db.js'
import { DockerHost, type HostAdapter } from './docker/host.js'
import type { Db } from './db.js'
import { AppService } from './apps/service.js'
import { SourceManager } from './apps/source.js'
import { FileService } from './files/service.js'
import { StacksRemote } from './stacks/remote.js'
import { SnapshotService } from './snapshots/service.js'
import { DiskService } from './disk/service.js'
import { HostFs } from './files/host.js'
import { OsService } from './os/service.js'
import { HostRunner } from './diag/runner.js'
import { ProcessService } from './diag/processes.js'
import { NetworkService } from './diag/network.js'
import { DiagnosisService } from './diag/diagnosis.js'
import { TimelineService } from './diag/timeline.js'
import { readBackupStatus } from './alerts/service.js'
import { defaultDomain, RouteService } from './routes/service.js'
import { StackService } from './stacks/service.js'

/** Dependências compartilhadas entre o servidor HTTP e a CLI: mesmo banco, mesmo Docker, mesmos stacks. */
export function createDeps(config: Config) {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
  const db = openDb(join(config.dataDir, 'capataz.db'))
  const host = new DockerHost(LOCAL_HOST_ID)
  const stacks = config.stacksDir ? new StackService(config.stacksDir, host, config.composeBin) : null
  const sources = new SourceManager(config.dataDir)
  const apps = stacks
    ? new AppService(db, stacks, host, sources, {
        dataDir: config.dataDir,
        tailscaleIp: config.tailscaleIp,
      })
    : null
  // As cópias de dados dos apps nunca aparecem no explorador (mesmo quando a pasta fica dentro de uma raiz).
  const files = config.fileRoots.length ? new FileService(db, config.fileRoots, host, stacks, [config.snapshotDir, config.dataDir].filter((d): d is string => !!d)) : null
  const stacksRemote =
    stacks && config.stacksRemote ? new StacksRemote(db, stacks, sources, config.stacksRemote, { branch: config.stacksRemoteBranch }) : null
  const snapshots = stacks && config.snapshotDir ? new SnapshotService(host, stacks, config.snapshotDir, { maxBytes: config.snapshotMaxBytes }) : null
  const disk = new DiskService(db, host, stacks)
  const domain = config.appsDomain ?? (config.tailscaleIp ? defaultDomain(config.tailscaleIp) : null)
  const routes =
    stacks && config.caddyAppsDir && domain && config.tailscaleIp
      ? new RouteService(stacks, host, {
          domain,
          appsDir: config.caddyAppsDir,
          caddyContainer: config.caddyContainer,
          upstreamHost: config.tailscaleIp,
          httpsPort: config.appsHttpsPort,
        })
      : null
  const hostFs = config.hostRoot ? new HostFs(host) : null
  // Sistema e serviços do servidor: o mesmo poder de root da raiz do explorador (mesma chave).
  const os = config.hostRoot ? new OsService(host, db) : null
  const diag = config.hostRoot ? createDiag(host, db, os, () => readBackupStatus(config.backupStatusDir, config.backupMaxAgeHours)) : null
  return { db, host, stacks, apps, files, stacksRemote, snapshots, disk, routes, hostFs, os, diag, tailscaleIp: config.tailscaleIp }
}

/** Ferramentas para resolver problemas: processos, rede, diagnóstico e linha do tempo (rodam no host). */
export function createDiag(host: HostAdapter, db: Db, os: OsService | null, backup: () => ReturnType<typeof readBackupStatus>) {
  const runner = new HostRunner(host)
  return {
    procs: new ProcessService(runner),
    net: new NetworkService(runner),
    diagnosis: new DiagnosisService(runner, { backup, os: () => os?.cached() ?? null }),
    timeline: new TimelineService(runner, db, backup),
  }
}
export type Diag = ReturnType<typeof createDiag>
