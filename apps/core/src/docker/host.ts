import { randomBytes } from 'node:crypto'
import type {
  ContainerDetail,
  ContainerStats,
  ContainerSummary,
  HostInfo,
  ImageSummary,
  NetworkSummary,
  VolumeSummary,
} from '@capataz/shared'
import Docker from 'dockerode'
import { PassThrough, type Duplex, type Readable } from 'node:stream'
import { ApiFailure, dockerStatus } from '../errors.js'
import { redact, redactLabels } from '../redact.js'
import {
  DockerContainerListItem,
  DockerImage,
  DockerInfo,
  DockerInspect,
  DockerNetwork,
  DockerStats,
  DockerVolumes,
} from './schemas.js'

export const PROTECTED_LABEL = 'capataz.protected'

/** O que a política precisa saber sobre o alvo de uma operação. */
export type ContainerTarget = { name: string; protected: boolean; running: boolean }

export type Shell = { name: string; stream: Duplex; resize(cols: number, rows: number): Promise<void>; close?(): Promise<void> }

/** Um projeto compose como o Docker o vê (pelas labels dos containers). */
export type ComposeProject = {
  project: string
  configFiles: string[]
  workingDir: string | null
  protected: boolean
  running: number
  total: number
  services: string[]
}

/** Uma montagem de container, para o explorador saber quem usa cada pasta. */
export type ContainerMountInfo = {
  container: string
  running: boolean
  source: string
  destination: string
  /** bind | volume | tmpfs… (ausente em dados antigos de teste) */
  type?: string
  /** Nome do volume nomeado. */
  name?: string | null
  /** Projeto compose do container. */
  stack?: string | null
  /** Montada com escrita (ausente = sim, em dados antigos de teste). */
  rw?: boolean
}

/** Tarefa num container auxiliar descartável (sem rede), para ler e gravar dados de apps como root. */
export type TaskSpec = {
  image: string
  cmd: string[]
  binds?: string[]
  volumesFrom?: string[]
  timeoutMs?: number
  /**
   * Roda o comando no próprio servidor (nsenter nos namespaces do init, como root do host).
   * Só para scripts fixos do core (sistema operacional e serviços), com argumentos validados.
   */
  hostNs?: boolean
}

/** Evento de container do Docker (lista reduzida ao que importa para a linha do tempo). */
export type DockerEvent = { time: number; action: string; name: string; exitCode: string | null }

/** Imagem em uso por um serviço: a referência do compose e o id exato (para rollback). */
export type ServiceImage = { service: string; ref: string; id: string }

/** Um servidor com Docker. Fase 1: só o local; Fase 6 adiciona nós remotos com a mesma interface. */
export interface HostAdapter {
  readonly id: string
  info(): Promise<HostInfo>
  listContainers(all: boolean): Promise<ContainerSummary[]>
  target(ref: string): Promise<ContainerTarget>
  inspect(ref: string): Promise<ContainerDetail>
  stats(ref: string): Promise<ContainerStats>
  logs(ref: string, tail: number): Promise<string>
  followLogs(ref: string, tail: number, onData: (chunk: string) => void): Promise<() => void>
  start(ref: string): Promise<void>
  stop(ref: string): Promise<void>
  restart(ref: string): Promise<void>
  listImages(): Promise<ImageSummary[]>
  listVolumes(): Promise<VolumeSummary[]>
  listNetworks(): Promise<NetworkSummary[]>
  openShell(ref: string, cols: number, rows: number): Promise<Shell>
  /** Shell root no próprio servidor (auxiliar privilegiado que entra nos namespaces do PID 1). `close` mata e remove. */
  openHostShell(image: string, cols: number, rows: number): Promise<Shell>
  /** Remove auxiliares que ficaram para trás (queda do core no meio de uma tarefa). Só os do Capataz, pelo rótulo. */
  cleanupTasks(): Promise<number>
  listProjects(): Promise<ComposeProject[]>
  projectImages(project: string): Promise<ServiceImage[]>
  tagImage(id: string, ref: string): Promise<void>
  removeContainer(ref: string): Promise<void>
  pruneImages(): Promise<{ removed: number; reclaimedBytes: number }>
  mounts(): Promise<ContainerMountInfo[]>
  /** Build pelo builder clássico da API (sem o container privilegiado do BuildKit). */
  buildImage(context: Readable, tag: string, dockerfile: string, onLog: (line: string) => void): Promise<void>
  /** Digests da imagem local (RepoDigests) e o que a tag aponta hoje no registry (null se não deu para consultar). */
  imageDigests(ref: string): Promise<{ local: string[]; remote: string | null }>
  /** Roda um comando sem TTY e devolve a saída (limitada a 2 MB, 15 s). */
  execCapture(ref: string, cmd: string[]): Promise<{ code: number; stdout: string; stderr: string }>
  /** Tar de um caminho do container (API archive; funciona com o container parado). */
  archive(ref: string, path: string): Promise<Readable>
  runTask(spec: TaskSpec): Promise<{ code: number; output: string }>
  /** Eventos de containers (morreu, OOM, reiniciou…) entre dois instantes (ms). O Docker guarda só desde que subiu. */
  events(since: number, until: number): Promise<DockerEvent[]>
  /** Tar de um caminho visto pelo auxiliar (criado e não iniciado). `done` remove o auxiliar. */
  taskArchive(spec: Omit<TaskSpec, 'cmd'>, path: string): Promise<{ stream: Readable; done: () => Promise<void> }>
  /** Extrai um tar num caminho visto pelo auxiliar (criado e não iniciado), e remove o auxiliar. */
  taskPut(spec: Omit<TaskSpec, 'cmd'>, path: string, tar: Readable): Promise<void>
  /** docker system df: tamanho dos volumes e do cache de build (null se o proxy não deixar). */
  systemDf(): Promise<{ volumes: { name: string; sizeBytes: number | null; refCount: number }[]; buildCacheBytes: number; buildCacheReclaimableBytes: number } | null>
  removeImage(id: string): Promise<void>
  removeVolume(name: string): Promise<void>
  pruneBuildCache(): Promise<{ reclaimedBytes: number }>
  /** Labels de um volume (para não apagar volume protegido). */
  volumeLabels(name: string): Promise<Record<string, string>>
}

export function parseHealth(status: string): ContainerSummary['health'] {
  if (status.includes('(healthy)')) return 'healthy'
  if (status.includes('(unhealthy)')) return 'unhealthy'
  if (status.includes('(health: starting)')) return 'starting'
  return 'none'
}

export function mapContainer(raw: unknown): ContainerSummary {
  const c = DockerContainerListItem.parse(raw)
  return {
    id: c.Id.slice(0, 12),
    name: c.Names[0]?.replace(/^\//, '') ?? c.Id.slice(0, 12),
    image: c.Image,
    state: c.State,
    status: c.Status,
    health: parseHealth(c.Status),
    stack: c.Labels['com.docker.compose.project'] ?? null,
    ports: c.Ports.filter((p) => p.PublicPort).map((p) => ({
      ip: p.IP ?? '',
      publicPort: p.PublicPort!,
      privatePort: p.PrivatePort,
      type: p.Type,
    })),
    protected: c.Labels[PROTECTED_LABEL] === 'true',
    createdAt: c.Created * 1000,
  }
}

// Containers sem TTY multiplexam stdout/stderr: cabeçalho de 8 bytes [stream, 0, 0, 0, tamanho uint32 BE].
export function demux(buf: Buffer): string {
  const parts: Buffer[] = []
  let offset = 0
  while (offset + 8 <= buf.length) {
    const size = buf.readUInt32BE(offset + 4)
    parts.push(buf.subarray(offset + 8, offset + 8 + size))
    offset += 8 + size
  }
  return Buffer.concat(parts).toString('utf8')
}

const MASK = '••••••'

export class DockerHost implements HostAdapter {
  private readonly docker: Docker

  constructor(
    readonly id: string,
    docker?: Docker,
  ) {
    // Lê DOCKER_HOST (ex.: tcp://socket-proxy:2375) ou usa o socket local.
    this.docker = docker ?? new Docker()
  }

  private async inspectRaw(ref: string) {
    try {
      return DockerInspect.parse(await this.docker.getContainer(ref).inspect())
    } catch (err) {
      if (dockerStatus(err) === 404) throw new ApiFailure('not_found', `container "${ref}" não encontrado`)
      throw err
    }
  }

  async info(): Promise<HostInfo> {
    const i = DockerInfo.parse(await this.docker.info())
    return {
      hostId: this.id,
      hostname: i.Name,
      os: i.OperatingSystem,
      kernel: i.KernelVersion,
      arch: i.Architecture,
      cpus: i.NCPU,
      memTotalBytes: i.MemTotal,
      dockerVersion: i.ServerVersion,
      containersRunning: i.ContainersRunning,
      containersStopped: i.ContainersStopped + (i.ContainersPaused ?? 0),
      images: i.Images,
    }
  }

  async listContainers(all: boolean) {
    return (await this.docker.listContainers({ all })).map(mapContainer)
  }

  async target(ref: string): Promise<ContainerTarget> {
    const c = await this.inspectRaw(ref)
    return {
      name: c.Name.replace(/^\//, ''),
      protected: c.Config.Labels[PROTECTED_LABEL] === 'true',
      running: c.State.Running,
    }
  }

  async inspect(ref: string): Promise<ContainerDetail> {
    const c = await this.inspectRaw(ref)
    const status = c.State.Health?.Status
    const health: ContainerDetail['health'] =
      status === 'healthy' || status === 'unhealthy' || status === 'starting' ? status : 'none'
    return {
      id: c.Id.slice(0, 12),
      name: c.Name.replace(/^\//, ''),
      image: c.Config.Image,
      state: c.State.Status,
      status: c.State.Status,
      health,
      stack: c.Config.Labels['com.docker.compose.project'] ?? null,
      ports: [],
      protected: c.Config.Labels[PROTECTED_LABEL] === 'true',
      createdAt: Date.parse(c.Created),
      // Comando e rótulos também carregam segredo (--password xyz, basicauth do Traefik): mesma redação do env.
      command: redact([...c.Config.Entrypoint, ...c.Config.Cmd].join(' ')),
      restartPolicy: c.HostConfig.RestartPolicy?.Name || 'no',
      startedAt: c.State.Running ? (c.State.StartedAt ?? null) : null,
      networkMode: c.HostConfig.NetworkMode ?? 'default',
      privileged: c.HostConfig.Privileged ?? false,
      // Valores nunca saem do core na Fase 1: o nome da variável já basta para diagnosticar.
      env: c.Config.Env.map((e) => ({ key: e.split('=')[0] ?? e, value: MASK })),
      mounts: c.Mounts.map((m) => ({
        type: m.Type,
        name: m.Name ?? null,
        source: m.Source ?? '',
        destination: m.Destination,
        rw: m.RW ?? false,
      })),
      networks: Object.keys(c.NetworkSettings?.Networks ?? {}),
      labels: redactLabels(c.Config.Labels),
    }
  }

  async stats(ref: string): Promise<ContainerStats> {
    await this.inspectRaw(ref)
    const s = DockerStats.parse(await this.docker.getContainer(ref).stats({ stream: false }))
    const cpuDelta = s.cpu_stats.cpu_usage.total_usage - s.precpu_stats.cpu_usage.total_usage
    const systemDelta = (s.cpu_stats.system_cpu_usage ?? 0) - (s.precpu_stats.system_cpu_usage ?? 0)
    const cpus = s.cpu_stats.online_cpus ?? (s.cpu_stats.cpu_usage.percpu_usage.length || 1)
    // cgroup v2 conta page cache como inactive_file; `docker stats` desconta, aqui também.
    const cache = s.memory_stats?.stats?.inactive_file ?? 0
    const nets = Object.values(s.networks ?? {})
    return {
      cpuPercent: systemDelta > 0 ? Math.round((cpuDelta / systemDelta) * cpus * 1000) / 10 : 0,
      memUsedBytes: Math.max(0, (s.memory_stats?.usage ?? 0) - cache),
      memLimitBytes: s.memory_stats?.limit ?? 0,
      netRxBytes: nets.reduce((sum, n) => sum + n.rx_bytes, 0),
      netTxBytes: nets.reduce((sum, n) => sum + n.tx_bytes, 0),
      pids: s.pids_stats?.current ?? 0,
    }
  }

  async logs(ref: string, tail: number) {
    const c = await this.inspectRaw(ref)
    const buf = await this.docker
      .getContainer(ref)
      .logs({ stdout: true, stderr: true, tail, timestamps: true, follow: false })
    return c.Config.Tty ? buf.toString('utf8') : demux(buf)
  }

  async followLogs(ref: string, tail: number, onData: (chunk: string) => void) {
    const c = await this.inspectRaw(ref)
    const stream = (await this.docker
      .getContainer(ref)
      .logs({ stdout: true, stderr: true, follow: true, tail, timestamps: true })) as Readable
    if (c.Config.Tty) {
      stream.on('data', (b: Buffer) => onData(b.toString('utf8')))
    } else {
      const out = new PassThrough()
      out.on('data', (b: Buffer) => onData(b.toString('utf8')))
      this.docker.modem.demuxStream(stream, out, out)
    }
    return () => stream.destroy()
  }

  private async control(ref: string, action: 'start' | 'stop' | 'restart') {
    await this.inspectRaw(ref)
    const container = this.docker.getContainer(ref)
    try {
      if (action === 'start') await container.start()
      else if (action === 'stop') await container.stop()
      else await container.restart()
    } catch (err) {
      // 304: já estava no estado pedido. Para quem clicou, o resultado é o mesmo.
      if (dockerStatus(err) !== 304) throw err
    }
  }

  start(ref: string) {
    return this.control(ref, 'start')
  }

  stop(ref: string) {
    return this.control(ref, 'stop')
  }

  restart(ref: string) {
    return this.control(ref, 'restart')
  }

  async listImages(): Promise<ImageSummary[]> {
    const [images, containers] = await Promise.all([
      this.docker.listImages(),
      this.docker.listContainers({ all: true }),
    ])
    const usage = new Map<string, number>()
    for (const raw of containers) {
      const c = DockerContainerListItem.parse(raw)
      if (c.ImageID) usage.set(c.ImageID, (usage.get(c.ImageID) ?? 0) + 1)
    }
    return images.map((raw) => {
      const i = DockerImage.parse(raw)
      return {
        id: i.Id.replace(/^sha256:/, '').slice(0, 12),
        fullId: i.Id,
        tags: i.RepoTags.filter((t) => t !== '<none>:<none>'),
        sizeBytes: i.Size,
        createdAt: i.Created * 1000,
        containers: usage.get(i.Id) ?? 0,
      }
    })
  }

  async listVolumes(): Promise<VolumeSummary[]> {
    const [volumes, containers] = await Promise.all([
      this.docker.listVolumes(),
      this.docker.listContainers({ all: true }),
    ])
    const usedBy = new Map<string, string[]>()
    for (const raw of containers) {
      const c = DockerContainerListItem.parse(raw)
      const name = c.Names[0]?.replace(/^\//, '') ?? c.Id.slice(0, 12)
      for (const m of c.Mounts) {
        if (m.Type === 'volume' && m.Name) usedBy.set(m.Name, [...(usedBy.get(m.Name) ?? []), name])
      }
    }
    return DockerVolumes.parse(volumes).Volumes.map((v) => ({
      name: v.Name,
      driver: v.Driver,
      mountpoint: v.Mountpoint,
      createdAt: v.CreatedAt ?? null,
      anonymous: /^[0-9a-f]{64}$/.test(v.Name),
      usedBy: usedBy.get(v.Name) ?? [],
    }))
  }

  async listNetworks(): Promise<NetworkSummary[]> {
    const [networks, containers] = await Promise.all([
      this.docker.listNetworks(),
      this.docker.listContainers({ all: true }),
    ])
    // A listagem de redes não traz os containers; montamos a partir dos containers.
    const members = new Map<string, string[]>()
    for (const raw of containers) {
      const c = DockerContainerListItem.parse(raw)
      const name = c.Names[0]?.replace(/^\//, '') ?? c.Id.slice(0, 12)
      for (const net of Object.keys(c.NetworkSettings?.Networks ?? {})) {
        members.set(net, [...(members.get(net) ?? []), name])
      }
    }
    return networks.map((raw) => {
      const n = DockerNetwork.parse(raw)
      return {
        id: n.Id.slice(0, 12),
        name: n.Name,
        driver: n.Driver,
        scope: n.Scope,
        internal: n.Internal ?? false,
        containers: members.get(n.Name) ?? [],
      }
    })
  }

  async listProjects(): Promise<ComposeProject[]> {
    const projects = new Map<string, ComposeProject>()
    for (const raw of await this.docker.listContainers({ all: true })) {
      const c = DockerContainerListItem.parse(raw)
      const project = c.Labels['com.docker.compose.project']
      if (!project) continue
      const p = projects.get(project) ?? {
        project,
        configFiles: (c.Labels['com.docker.compose.project.config_files'] ?? '').split(',').filter(Boolean),
        workingDir: c.Labels['com.docker.compose.project.working_dir'] ?? null,
        protected: false,
        running: 0,
        total: 0,
        services: [],
      }
      p.total++
      if (c.State === 'running') p.running++
      if (c.Labels[PROTECTED_LABEL] === 'true') p.protected = true
      const service = c.Labels['com.docker.compose.service']
      if (service && !p.services.includes(service)) p.services.push(service)
      projects.set(project, p)
    }
    return [...projects.values()]
  }

  async projectImages(project: string): Promise<ServiceImage[]> {
    const items = await this.docker.listContainers({
      all: true,
      filters: { label: [`com.docker.compose.project=${project}`] },
    })
    return items.map((raw) => {
      const c = DockerContainerListItem.parse(raw)
      return { service: c.Labels['com.docker.compose.service'] ?? c.Names[0] ?? '?', ref: c.Image, id: c.ImageID ?? '' }
    })
  }

  async imageDigests(ref: string) {
    const image = this.docker.getImage(ref)
    const local = await image.inspect().then(
      (i) => (i.RepoDigests ?? []).map((d) => d.split('@')[1] ?? '').filter(Boolean),
      () => [] as string[],
    )
    // HEAD no manifesto, pelo proxy (DISTRIBUTION=1). Não conta no limite de pulls do Docker Hub.
    const remote = local.length
      ? await image.distribution().then(
          (d) => (d as { Descriptor?: { digest?: string } }).Descriptor?.digest ?? null,
          () => null,
        )
      : null
    return { local, remote }
  }

  async tagImage(id: string, ref: string) {
    // "repo:tag" ou "registry:5000/repo:tag": a tag é o que vem depois do último ":" que não faz parte do host.
    const at = ref.lastIndexOf(':')
    const hasTag = at > ref.lastIndexOf('/')
    await this.docker.getImage(id).tag({ repo: hasTag ? ref.slice(0, at) : ref, tag: hasTag ? ref.slice(at + 1) : 'latest' })
  }

  async removeContainer(ref: string) {
    const c = await this.inspectRaw(ref)
    if (c.State.Running) throw new ApiFailure('conflict', `${c.Name.replace(/^\//, '')} está rodando; pare antes de remover`)
    // Sem v=true: volumes anônimos ficam (remover dados nunca é efeito colateral).
    await this.docker.getContainer(ref).remove({ v: false })
  }

  async pruneImages() {
    // Só dangling (sem tag). Imagens de rollback guardadas por tag não entram.
    const r = (await this.docker.pruneImages({ filters: { dangling: ['true'] } })) as {
      ImagesDeleted?: unknown[] | null
      SpaceReclaimed?: number
    }
    return { removed: r.ImagesDeleted?.length ?? 0, reclaimedBytes: r.SpaceReclaimed ?? 0 }
  }

  async mounts(): Promise<ContainerMountInfo[]> {
    const out: ContainerMountInfo[] = []
    for (const raw of await this.docker.listContainers({ all: true })) {
      const c = DockerContainerListItem.parse(raw)
      const name = c.Names[0]?.replace(/^\//, '') ?? c.Id.slice(0, 12)
      for (const m of c.Mounts) {
        if (m.Source && m.Destination) {
          out.push({
            container: name,
            running: c.State === 'running',
            source: m.Source,
            destination: m.Destination,
            type: m.Type ?? undefined,
            name: m.Name ?? null,
            stack: c.Labels['com.docker.compose.project'] ?? null,
            rw: m.RW ?? true,
          })
        }
      }
    }
    return out
  }

  async buildImage(context: Readable, tag: string, dockerfile: string, onLog: (line: string) => void) {
    // version=1 = builder clássico: pelo proxy, o BuildKit criaria um container privilegiado escondido (achado 5).
    const stream = await this.docker.buildImage(context, { t: tag, dockerfile, rm: true, forcerm: true, version: '1' })
    await new Promise<void>((resolve, reject) => {
      this.docker.modem.followProgress(
        stream,
        (err: Error | null, events: { error?: string; errorDetail?: { message?: string } }[]) => {
          const failed = events?.find((e) => e.error || e.errorDetail)
          if (err) reject(err)
          else if (failed) reject(new Error(failed.errorDetail?.message ?? failed.error ?? 'build falhou'))
          else resolve()
        },
        (event: { stream?: string; status?: string; error?: string }) => {
          const line = event.stream ?? event.status ?? event.error
          if (line) onLog(line.replace(/\n$/, ''))
        },
      )
    })
  }

  async execCapture(ref: string, cmd: string[]) {
    const exec = await this.docker.getContainer(ref).exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true, Tty: false })
    const stream = (await exec.start({ hijack: true, stdin: false })) as unknown as Readable
    const chunks: Buffer[] = []
    let size = 0
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        stream.destroy()
        reject(new Error('o comando demorou demais'))
      }, 15_000)
      stream.on('data', (b: Buffer) => {
        size += b.length
        if (size <= 2 * 1024 * 1024) chunks.push(b)
      })
      stream.on('end', () => (clearTimeout(timer), resolve()))
      stream.on('error', (e) => (clearTimeout(timer), reject(e)))
    })
    // Sem TTY, o Docker multiplexa stdout (1) e stderr (2) com um cabeçalho de 8 bytes por bloco.
    const buf = Buffer.concat(chunks)
    let stdout = ''
    let stderr = ''
    for (let o = 0; o + 8 <= buf.length; ) {
      const len = buf.readUInt32BE(o + 4)
      const part = buf.subarray(o + 8, o + 8 + len).toString('utf8')
      if (buf[o] === 2) stderr += part
      else stdout += part
      o += 8 + len
    }
    const info = await exec.inspect()
    return { code: info.ExitCode ?? -1, stdout, stderr }
  }

  async archive(ref: string, path: string): Promise<Readable> {
    return (await this.docker.getContainer(ref).getArchive({ path })) as unknown as Readable
  }

  async systemDf() {
    const r = (await this.docker.df().catch(() => null)) as {
      Volumes?: { Name: string; UsageData?: { Size?: number; RefCount?: number } | null }[] | null
      BuildCache?: { Size?: number; InUse?: boolean; Shared?: boolean }[] | null
    } | null
    if (!r) return null
    const cache = r.BuildCache ?? []
    return {
      volumes: (r.Volumes ?? []).map((v) => ({
        name: v.Name,
        sizeBytes: v.UsageData?.Size !== undefined && v.UsageData.Size >= 0 ? v.UsageData.Size : null,
        refCount: v.UsageData?.RefCount ?? 0,
      })),
      buildCacheBytes: cache.reduce((t, c) => t + (c.Size ?? 0), 0),
      buildCacheReclaimableBytes: cache.filter((c) => !c.InUse && !c.Shared).reduce((t, c) => t + (c.Size ?? 0), 0),
    }
  }

  // Um item por vez, sempre pelo nome/id exato: nada de prune geral (que já levou volumes de verdade).
  async removeImage(id: string) {
    await this.docker.getImage(id).remove({ noprune: false, force: false }).catch((err: { statusCode?: number; message: string }) => {
      if (err.statusCode === 409) throw new ApiFailure('conflict', 'a imagem está em uso por um container (mesmo parado); remova o container antes')
      throw err
    })
  }

  async removeVolume(name: string) {
    await this.docker.getVolume(name).remove().catch((err: { statusCode?: number; message: string }) => {
      if (err.statusCode === 409) throw new ApiFailure('conflict', 'o volume está em uso por um container (mesmo parado)')
      throw err
    })
  }

  async volumeLabels(name: string) {
    const v = (await this.docker.getVolume(name).inspect()) as { Labels?: Record<string, string> | null }
    return v.Labels ?? {}
  }

  async pruneBuildCache() {
    // Só o cache de build (camadas intermediárias), nunca imagens, containers ou volumes.
    const r = (await this.docker.pruneBuilder()) as { SpaceReclaimed?: number }
    return { reclaimedBytes: r.SpaceReclaimed ?? 0 }
  }

  private async ensureImage(ref: string) {
    if (await this.docker.getImage(ref).inspect().then(() => true, () => false)) return
    const stream = await this.docker.pull(ref)
    await new Promise<void>((resolve, reject) =>
      this.docker.modem.followProgress(stream, (err: Error | null) => (err ? reject(err) : resolve())),
    )
  }

  async runTask(spec: TaskSpec) {
    await this.ensureImage(spec.image)
    const c = await this.docker.createContainer({
      name: `capataz-tarefa-${randomBytes(4).toString('hex')}`,
      Image: spec.image,
      Cmd: spec.hostNs ? ['nsenter', '-t', '1', '-m', '-u', '-i', '-n', '-p', '--', ...spec.cmd] : spec.cmd,
      Labels: { 'capataz.task': 'true' },
      HostConfig: spec.hostNs
        ? // No host: precisa de privilégio e do PID do servidor; nada montado, rede só a do host (via nsenter).
          { Privileged: true, PidMode: 'host', NetworkMode: 'none', ReadonlyRootfs: true }
        : // Auxiliar mínimo: sem rede, sem gravar no próprio sistema de arquivos, sem ganhar privilégio,
          // só as capacidades de ler/gravar arquivos de qualquer dono e preservar o dono na restauração.
          {
            Binds: spec.binds ?? [],
            VolumesFrom: spec.volumesFrom ?? [],
            NetworkMode: 'none',
            ReadonlyRootfs: true,
            CapDrop: ['ALL'],
            CapAdd: ['CHOWN', 'DAC_OVERRIDE', 'DAC_READ_SEARCH', 'FOWNER', 'FSETID'],
            SecurityOpt: ['no-new-privileges'],
          },
    })
    try {
      await c.start()
      const timeout = spec.timeoutMs ?? 30 * 60_000
      const res = (await Promise.race([
        c.wait(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('a tarefa demorou demais')), timeout).unref()),
      ])) as { StatusCode: number }
      const logs = (await c.logs({ stdout: true, stderr: true, follow: false })) as unknown as Buffer
      return { code: res.StatusCode, output: demux(logs) }
    } finally {
      // Sempre pelo id deste container: nada de prune.
      await c.remove({ force: true }).catch(() => {})
    }
  }

  /** Auxiliar criado e não iniciado: o Docker monta as pastas para o archive (como no `docker cp`). */
  private async taskContainer(spec: Omit<TaskSpec, 'cmd'>) {
    await this.ensureImage(spec.image)
    return this.docker.createContainer({
      name: `capataz-tarefa-${randomBytes(4).toString('hex')}`,
      Image: spec.image,
      Cmd: ['true'],
      Labels: { 'capataz.task': 'true' },
      HostConfig: {
        Binds: spec.binds ?? [],
        NetworkMode: 'none',
        ReadonlyRootfs: true,
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'],
      },
    })
  }

  async taskArchive(spec: Omit<TaskSpec, 'cmd'>, path: string) {
    const c = await this.taskContainer(spec)
    const done = () => c.remove({ force: true }).then(() => undefined, () => undefined)
    try {
      const stream = (await c.getArchive({ path })) as unknown as Readable
      return { stream, done }
    } catch (err) {
      await done()
      throw err
    }
  }

  async taskPut(spec: Omit<TaskSpec, 'cmd'>, path: string, tar: Readable) {
    const c = await this.taskContainer(spec)
    try {
      await c.putArchive(tar as unknown as NodeJS.ReadableStream, { path, noOverwriteDirNonDir: true })
    } finally {
      await c.remove({ force: true }).catch(() => {})
    }
  }

  async openHostShell(image: string, cols: number, rows: number): Promise<Shell> {
    await this.ensureImage(image)
    const c = await this.docker.createContainer({
      name: `capataz-shell-servidor-${randomBytes(4).toString('hex')}`,
      Image: image,
      // Entra em todos os namespaces do init do servidor: é o mesmo que um login root no host.
      Cmd: ['nsenter', '-t', '1', '-m', '-u', '-i', '-n', '-p', '--', '/bin/sh', '-c', 'cd /root 2>/dev/null; if [ -x /bin/bash ]; then exec /bin/bash -l; else exec /bin/sh -l; fi'],
      Tty: true,
      OpenStdin: true,
      StdinOnce: false,
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Env: ['TERM=xterm-256color', 'HOME=/root'],
      Labels: { 'capataz.task': 'true', 'capataz.host-shell': 'true' },
      HostConfig: { Privileged: true, PidMode: 'host', NetworkMode: 'none' },
    })
    const stream = (await c.attach({ stream: true, stdin: true, stdout: true, stderr: true, hijack: true })) as unknown as Duplex
    await c.start()
    const resize = (w: number, h: number) => c.resize({ w, h }).then(() => undefined)
    await resize(cols, rows).catch(() => {})
    const close = () => c.remove({ force: true }).then(() => undefined, () => undefined)
    stream.on('end', () => void close())
    return { name: 'servidor', stream, resize, close }
  }

  async events(since: number, until: number): Promise<DockerEvent[]> {
    const stream = (await this.docker.getEvents({
      since: Math.floor(since / 1000),
      until: Math.floor(until / 1000),
      filters: { type: ['container'], event: ['die', 'oom', 'kill', 'restart', 'start', 'health_status'] },
    } as never)) as unknown as Readable
    const out: DockerEvent[] = []
    let buf = ''
    await new Promise<void>((resolve) => {
      const done = () => resolve()
      const timer = setTimeout(() => (stream.destroy(), done()), 10_000)
      timer.unref()
      stream.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8')
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i)
          buf = buf.slice(i + 1)
          try {
            const e = JSON.parse(line) as { timeNano?: number; time?: number; Action?: string; Actor?: { Attributes?: Record<string, string> } }
            if (out.length < 3000) {
              out.push({
                time: e.timeNano ? Math.floor(e.timeNano / 1e6) : (e.time ?? 0) * 1000,
                action: e.Action ?? '',
                name: e.Actor?.Attributes?.name ?? '?',
                exitCode: e.Actor?.Attributes?.exitCode ?? null,
              })
            }
          } catch {
            // linha incompleta ou estranha: ignora
          }
        }
      })
      stream.on('end', () => (clearTimeout(timer), done()))
      stream.on('error', () => (clearTimeout(timer), done()))
    })
    return out
  }

  async cleanupTasks() {
    const list = await this.docker.listContainers({ all: true, filters: { label: ['capataz.task=true'] } })
    for (const c of list) await this.docker.getContainer(c.Id).remove({ force: true }).catch(() => {})
    return list.length
  }

  async openShell(ref: string, cols: number, rows: number): Promise<Shell> {
    const target = await this.target(ref)
    const exec = await this.docker.getContainer(ref).exec({
      Cmd: ['/bin/sh', '-c', 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi'],
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: true,
      Env: ['TERM=xterm-256color'],
    })
    const stream = await exec.start({ hijack: true, stdin: true, Tty: true })
    const resize = (w: number, h: number) => exec.resize({ w, h }).then(() => undefined)
    await resize(cols, rows).catch(() => {})
    return { name: target.name, stream, resize }
  }
}
