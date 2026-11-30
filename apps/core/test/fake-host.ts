import { Readable } from 'node:stream'
import type { ContainerSummary } from '@capataz/shared'
import { PassThrough } from 'node:stream'
import type { ComposeProject, ContainerTarget, HostAdapter, ServiceImage } from '../src/docker/host.js'
import { ApiFailure } from '../src/errors.js'

type FakeContainer = {
  name: string
  running: boolean
  protected: boolean
  stack: string | null
  status?: string
  health?: ContainerSummary['health']
  image?: string
  id?: string
  ports?: ContainerSummary['ports']
}

export const JELLYFIN_ID = 'c4b9a2c4a77dea67a8d3bcf32731fb22a5e2d953c1da251e1cfe49c6d09679bb'
export const CAPATAZ_ID = 'aa11bb22cc33dd44ee55ff6677889900aa11bb22cc33dd44ee55ff6677889900'

/** Docker em memória para testar política, API e auditoria sem daemon. */
export class FakeHost implements HostAdapter {
  readonly id = 'local'
  readonly calls: string[] = []
  readonly containers = new Map<string, FakeContainer>([
    ['jellyfin', { name: 'jellyfin', running: true, protected: false, stack: 'jellyfin', id: JELLYFIN_ID, ports: [{ ip: '0.0.0.0', publicPort: 8096, privatePort: 8096, type: 'tcp' }] }],
    ['capataz', { name: 'capataz', running: true, protected: true, stack: 'capataz' }],
    ['parado', { name: 'parado', running: false, protected: false, stack: null }],
  ])

  private get(ref: string) {
    // Como o Docker: aceita o nome ou o id (inteiro ou o começo dele).
    const c = this.containers.get(ref) ?? [...this.containers.values()].find((x) => x.id && ref.length >= 12 && x.id.startsWith(ref))
    if (!c) throw new ApiFailure('not_found', `container "${ref}" não encontrado`)
    return c
  }

  async info() {
    return {
      hostId: this.id,
      hostname: 'fake',
      os: 'Fake OS',
      kernel: '0',
      arch: 'x86_64',
      cpus: 4,
      memTotalBytes: 8e9,
      dockerVersion: '29.0.0',
      containersRunning: 2,
      containersStopped: 1,
      images: 3,
    }
  }

  async listContainers(): Promise<ContainerSummary[]> {
    return [...this.containers.values()].map((c) => ({
      id: c.id ?? c.name,
      name: c.name,
      image: c.image ?? `${c.name}:latest`,
      state: c.running ? 'running' : 'exited',
      status: c.status ?? (c.running ? 'Up 1 hour' : 'Exited (0)'),
      health: c.health ?? 'none',
      stack: c.stack,
      ports: c.ports ?? [],
      protected: c.protected,
      createdAt: 0,
    }))
  }

  async target(ref: string): Promise<ContainerTarget> {
    const c = this.get(ref)
    return { name: c.name, protected: c.protected, running: c.running }
  }

  async inspect(ref: string) {
    const [summary] = (await this.listContainers()).filter((c) => c.name === this.get(ref).name)
    return {
      ...summary!,
      command: 'run',
      restartPolicy: 'unless-stopped',
      startedAt: null,
      networkMode: 'bridge',
      privileged: false,
      env: [{ key: 'DB_PASSWORD', value: '••••••' }],
      mounts: [],
      networks: ['bridge'],
      labels: {},
    }
  }

  async stats() {
    return { cpuPercent: 1, memUsedBytes: 1, memLimitBytes: 2, netRxBytes: 0, netTxBytes: 0, pids: 1 }
  }

  async logs(ref: string) {
    this.get(ref)
    return 'linha 1\nlinha 2\n'
  }

  async followLogs(ref: string, _tail: number, onData: (chunk: string) => void) {
    this.get(ref)
    onData('linha 1\n')
    return () => {}
  }

  async start(ref: string) {
    this.calls.push(`start:${ref}`)
    this.get(ref).running = true
  }

  async stop(ref: string) {
    this.calls.push(`stop:${ref}`)
    this.get(ref).running = false
  }

  async restart(ref: string) {
    this.calls.push(`restart:${ref}`)
    this.get(ref).running = true
  }

  readonly imageList: import('@capataz/shared').ImageSummary[] = []
  async listImages() {
    return this.imageList
  }

  async listVolumes() {
    return []
  }

  async listNetworks() {
    return []
  }

  async openShell(ref: string) {
    return { name: this.get(ref).name, stream: new PassThrough(), resize: async () => {} }
  }

  /** Shell do servidor falso: devolve o que recebe (eco), para o teste ver o caminho todo. */
  hostShellsOpen = 0
  async openHostShell() {
    const stream = new PassThrough()
    this.hostShellsOpen++
    return {
      name: 'servidor',
      stream,
      resize: async () => {},
      close: async () => {
        this.hostShellsOpen--
        stream.end()
      },
    }
  }

  async cleanupTasks() {
    return 0
  }

  /** Projetos compose fora dos containers acima (para os testes de stacks). */
  readonly projects: ComposeProject[] = []
  readonly images = new Map<string, ServiceImage[]>()
  readonly tagged: string[] = []
  pruned = 0

  async listProjects() {
    return this.projects
  }

  async projectImages(project: string) {
    return this.images.get(project) ?? []
  }

  /** Sistema de arquivos dos containers: caminho → conteúdo (string) ou pasta (null). */
  readonly fs = new Map<string, string | null>([
    ['/', null],
    ['/config', null],
    ['/config/app.yaml', 'porta: 8096\n'],
    ['/config/com|barra.txt', 'x'],
    ['/bin', null],
    ['/bin/programa', 'ELF\0\0binario'],
  ])
  /** Containers sem shell (imagem mínima). */
  readonly noShell = new Set<string>()

  /** Caddy falso: valida (ou recusa) e recarrega. */
  caddyValid = true
  readonly caddyCalls: string[] = []

  async execCapture(ref: string, cmd: string[]) {
    if (ref === 'capataz-caddy-1') {
      this.caddyCalls.push(cmd[1]!)
      if (cmd[1] === 'validate' && !this.caddyValid) return { code: 1, stdout: '', stderr: 'Error: adapting config: bad thing' }
      return { code: 0, stdout: 'Valid configuration', stderr: '' }
    }
    const c = this.get(ref)
    if (!c.running) throw new Error('(HTTP code 409) container is not running')
    if (this.noShell.has(ref)) return { code: 127, stdout: '', stderr: 'exec: "sh": executable file not found in $PATH' }
    const dir = cmd[4] ?? '/'
    if (this.fs.get(dir) !== null) return { code: 3, stdout: '', stderr: 'CAPATAZ:nodir\n' }
    const prefix = dir === '/' ? '/' : `${dir}/`
    const lines = [...this.fs.entries()]
      .filter(([p]) => p !== dir && p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
      .map(([p, v]) => `${v === null ? 'directory' : 'regular file'}|${v?.length ?? 4096}|1700000000|${v === null ? 'drwxr-xr-x' : '-rw-r--r--'}|root|${p.slice(prefix.length)}`)
    return { code: 0, stdout: lines.join('\n') + '\n', stderr: '' }
  }

  async archive(ref: string, path: string) {
    this.get(ref)
    if (!this.fs.has(path)) throw new Error('(HTTP code 404) no such container - Could not find the file')
    const content = this.fs.get(path)
    const header = Buffer.alloc(512)
    header.write(path.split('/').at(-1) || '.', 0)
    header.write((content?.length ?? 0).toString(8).padStart(11, '0'), 124)
    header.write(content === null ? '5' : '0', 156)
    const data = Buffer.from(content ?? '')
    const pad = Buffer.alloc((512 - (data.length % 512)) % 512)
    return Readable.from([header, data, pad, Buffer.alloc(1024)])
  }

  /** imagem → digests: local (o que está baixado) e remote (o que o registry tem hoje). */
  readonly digests = new Map<string, { local: string[]; remote: string | null }>()
  async imageDigests(ref: string) {
    return this.digests.get(ref) ?? { local: [], remote: null }
  }

  async tagImage(id: string, ref: string) {
    this.tagged.push(`${id}→${ref}`)
  }

  async removeContainer(ref: string) {
    const c = this.get(ref)
    if (c.running) throw new ApiFailure('conflict', `${c.name} está rodando; pare antes de remover`)
    this.calls.push(`remove:${ref}`)
    this.containers.delete(ref)
  }

  readonly builds: string[] = []
  /** Faz o próximo build falhar com esta mensagem. */
  failNextBuild: string | null = null

  async buildImage(context: import('node:stream').Readable, tag: string, _dockerfile: string, onLog: (l: string) => void) {
    let bytes = 0
    for await (const chunk of context) bytes += (chunk as Buffer).length
    onLog(`Step 1/1 : contexto de ${bytes} bytes`)
    if (this.failNextBuild) {
      const msg = this.failNextBuild
      this.failNextBuild = null
      throw new Error(msg)
    }
    this.builds.push(tag)
  }

  readonly mountList: import('../src/docker/host.js').ContainerMountInfo[] = []
  readonly volumes = new Map<string, { sizeBytes: number; labels: Record<string, string> }>([
    ['orfao_dados', { sizeBytes: 5_000_000, labels: { 'com.docker.compose.project': 'antigo' } }],
    ['capataz_capataz-data', { sizeBytes: 200_000, labels: { 'com.docker.compose.project': 'capataz' } }],
  ])
  readonly removedImages: string[] = []
  async systemDf() {
    return {
      volumes: [...this.volumes].map(([name, v]) => ({ name, sizeBytes: v.sizeBytes, refCount: this.mountList.filter((m) => m.name === name).length })),
      buildCacheBytes: 4_500_000_000,
      buildCacheReclaimableBytes: 4_000_000_000,
    }
  }
  async removeImage(id: string) {
    this.removedImages.push(id)
    const i = this.imageList.findIndex((x) => x.id === id)
    if (i >= 0) this.imageList.splice(i, 1)
  }
  async removeVolume(name: string) {
    this.volumes.delete(name)
  }
  async volumeLabels(name: string) {
    const v = this.volumes.get(name)
    if (!v) throw new Error('no such volume')
    return v.labels
  }
  async pruneBuildCache() {
    this.calls.push('builder-prune')
    return { reclaimedBytes: 4_000_000_000 }
  }

  /** Tarefas pedidas ao auxiliar (rótulo do script) e uma falha forçada. */
  readonly tasks: string[] = []
  failNextTask: string | null = null

  /** Executa de verdade, no disco local, o que os scripts do auxiliar fariam (tar/du), lendo os binds. */
  async runTask(spec: import('../src/docker/host.js').TaskSpec) {
    const { execFileSync } = await import('node:child_process')
    const { mkdirSync, readdirSync, rmSync, statSync } = await import('node:fs')
    const label = spec.cmd[3] ?? '?'
    this.tasks.push(label)
    if (spec.hostNs) return this.osTask(label, spec.cmd.slice(4))
    if (this.failNextTask) {
      const msg = this.failNextTask
      this.failNextTask = null
      return { code: 1, output: msg }
    }
    const bind = (target: string) => spec.binds?.find((b) => b.split(':')[1] === target)?.split(':')[0]
    const data = (i: number) => bind(`/data/${i}`)!
    if (label === 'du') {
      const size = (p: string): number => (statSync(p).isDirectory() ? readdirSync(p).reduce((t, f) => t + size(`${p}/${f}`), 0) : statSync(p).size)
      const lines = (spec.binds ?? []).map((b, i) => `${Math.ceil(size(b.split(':')[0]!) / 1024)}\t${i}`)
      return { code: 0, output: lines.join('\n') + '\n' }
    }
    const n = Number(spec.cmd[4])
    if (label === 'copia') {
      const out = bind('/out')!
      for (let i = 0; i < n; i++) execFileSync('tar', ['-czf', `${out}/item-${i}.tar.gz`, '-C', data(i), '.'])
      return { code: 0, output: '' }
    }
    if (label === 'restaura') {
      const input = bind('/in')!
      for (let i = 0; i < n; i++) {
        for (const f of readdirSync(data(i))) rmSync(`${data(i)}/${f}`, { recursive: true, force: true })
        mkdirSync(data(i), { recursive: true })
        execFileSync('tar', ['-xzf', `${input}/item-${i}.tar.gz`, '-C', data(i)])
      }
      return { code: 0, output: '' }
    }
    if (label === 'servidor') return this.hostTask(spec)
    return { code: 127, output: `tarefa desconhecida: ${label}` }
  }

  /** Sistema do servidor dos testes: saída dos scripts do OsService (rodam no host via nsenter). */
  readonly os = {
    calls: [] as string[][],
    status: [
      'OS|Ubuntu 26.04 LTS',
      'KERNEL|7.0.0-43-generic',
      'HOST|lab-teste',
      'UPTIME|5192.66',
      'LISTS|1795417895',
      'UNATTENDED|1',
      'PKG|alsa-ucm-conf/resolute-updates 1.2.15.3-1ubuntu1.7 all [upgradable from: 1.2.15.3-1ubuntu1.5]',
      'PKG|openssl/resolute-updates,resolute-security 3.5.1-1ubuntu2 amd64 [upgradable from: 3.5.1-1ubuntu1]',
      'PKG|docker-ce/resolute 5:29.1.0-1~ubuntu.26.04~resolute amd64 [upgradable from: 5:29.0.2-1~ubuntu.26.04~resolute]',
    ],
    services: [
      'U|apparmor.service          loaded    active   exited  Load AppArmor profiles',
      'U|docker.service            loaded    active   running Docker Application Container Engine',
      'U|ssh.service               loaded    active   running OpenBSD Secure Shell server',
      'U|● smbd.service            loaded    failed   failed  Samba SMB Daemon',
      'U|getty@tty1.service        loaded    active   running Getty on tty1',
      'F|apparmor.service          enabled         enabled',
      'F|docker.service            enabled         enabled',
      'F|ssh.service               enabled         enabled',
      'F|smbd.service              enabled         enabled',
      'F|getty@.service            enabled         enabled',
      'F|nfs-server.service        disabled        enabled',
    ],
    jobActive: 'active',
    jobEnd: null as string | null,
    failAction: null as string | null,
  }

  /** Processos do "servidor" dos testes (o /proc que o script leria). */
  readonly procs: FakeProc[] = [
    { pid: 1, name: 'systemd', ppid: 0, ticks: 1000, delta: 0, start: 16, rss: 3000, uid: 0, cgroup: '/../../init.scope', cmd: '/sbin/init' },
    { pid: 2, name: 'kthreadd', ppid: 0, ticks: 0, delta: 0, start: 16, rss: 0, uid: 0, cgroup: '/', cmd: '' },
    { pid: 50, name: 'kworker/0:1-events', ppid: 2, ticks: 10, delta: 2, start: 20, rss: 0, uid: 0, cgroup: '/', cmd: '' },
    { pid: 800, name: 'sshd', ppid: 1, ticks: 50, delta: 0, start: 500, rss: 2000, uid: 0, cgroup: '/../ssh.service', cmd: 'sshd: /usr/sbin/sshd -D' },
    { pid: 900, name: 'dockerd', ppid: 1, ticks: 9000, delta: 5, start: 600, rss: 30000, uid: 0, cgroup: '/../docker.service', cmd: '/usr/bin/dockerd -H fd://' },
    { pid: 1500, name: 'Web Content', ppid: 1, ticks: 100, delta: 1, start: 700, rss: 1000, uid: 1000, cgroup: '/../user.slice/user-1000.slice/session-3.scope', cmd: 'firefox -contentproc' },
    { pid: 2000, name: 'jellyfin', ppid: 1900, ticks: 50000, delta: 150, start: 9000, rss: 200000, uid: 1000, cgroup: `/../docker-${JELLYFIN_ID}.scope`, cmd: '/jellyfin/jellyfin --datadir /config --api-key=segredo123' },
    { pid: 2100, name: 'node', ppid: 2050, ticks: 3000, delta: 3, start: 9100, rss: 50000, uid: 1000, cgroup: `/../docker-${CAPATAZ_ID}.scope`, cmd: 'node dist/index.js' },
    { pid: 3000, name: 'stress', ppid: 1, ticks: 900, delta: 90, start: 12000, rss: 100000, uid: 0, cgroup: '/../stress.service', cmd: '/usr/bin/stress --cpu 1' },
  ]

  readonly diag = {
    killed: new Set<number>(),
    signals: [] as string[],
    tests: [] as string[][],
    cleanups: [] as string[],
    net: [
      'L|tcp LISTEN 0 4096 0.0.0.0:8096 0.0.0.0:* users:(("docker-proxy",pid=8118,fd=8))',
      'L|tcp LISTEN 0 4096 [::]:8096 [::]:* users:(("docker-proxy",pid=8119,fd=8))',
      'L|tcp LISTEN 0 4096 100.64.0.10:9443 0.0.0.0:* users:(("docker-proxy",pid=8200,fd=8))',
      'L|tcp LISTEN 0 128 *:22 *:* users:(("sshd",pid=800,fd=3))',
      'L|tcp LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:* users:(("python3",pid=3200,fd=3))',
      'L|tcp LISTEN 0 4096 127.0.0.1:5432 0.0.0.0:* users:(("postgres",pid=3300,fd=3))',
      'L|udp UNCONN 0 0 0.0.0.0:41641 0.0.0.0:* users:(("tailscaled",pid=5674,fd=20))',
      'L|udp UNCONN 0 0 127.0.0.53%lo:53 0.0.0.0:* users:(("systemd-resolve",pid=548,fd=16))',
      'L|tcp LISTEN 0 50 192.168.1.50:445 0.0.0.0:* users:(("smbd",pid=700,fd=3))',
      'I|lo UNKNOWN 127.0.0.1/8 ::1/128',
      'I|enp2s0 UP 192.168.1.50/24 fe80::1/64',
      'I|tailscale0 UNKNOWN 100.64.0.10/32',
      'I|br-01fb323046ec UP 172.31.250.1/29',
      'R|default via 192.168.1.1 dev enp2s0 proto dhcp src 192.168.1.50 metric 100',
      'FW|ufw',
      'FWL|Status: active',
      'FWL|',
      'FWL|To                         Action      From',
      'FWL|--                         ------      ----',
      'FWL|22/tcp                     ALLOW       Anywhere',
      'TS|' + JSON.stringify({
        BackendState: 'Running',
        TailscaleIPs: ['100.64.0.10'],
        Self: { HostName: 'lab-teste' },
        Peer: {
          a: { HostName: 'mac', OS: 'macOS', Online: true, TailscaleIPs: ['100.106.47.33'], LastSeen: '0001-01-01T00:00:00Z' },
          b: { HostName: 'celular', OS: 'android', Online: false, TailscaleIPs: ['100.70.1.2'], LastSeen: '2026-11-20T10:00:00Z' },
        },
      }),
    ],
    report: [
      'DF|/dev/sda2 460364840 442000000 18364840 96% /',
      'DF|/dev/sdb1 960302096 613209524 298238148 68% /srv/storage',
      'DI|/dev/sda2 29310976 1009260 28301716 4% /',
      'MEM|MemTotal:        7520324 kB',
      'MEM|MemAvailable:    4174972 kB',
      'MEM|SwapTotal:       4194300 kB',
      'MEM|SwapFree:        4060648 kB',
      'LOAD|1.31 1.64 1.46|4',
      'OOM|Out of memory: Killed process 4242 (jellyfin) total-vm:4000000kB',
      'FAILED|smbd.service loaded failed failed Samba SMB Daemon',
      'DOCKERERR|0',
      'DNS|ok',
      'NET|200',
      'TS|Running',
      'NTP|yes',
      'JOURNAL|2.1G',
      'APTCACHE|400000',
      'SMART|sda|PASSED',
      'SMART|sdb|PASSED',
    ],
  }
  /** Eventos do Docker dos testes. */
  readonly dockerEventList: import('../src/docker/host.js').DockerEvent[] = []
  async events(since: number, until: number) {
    return this.dockerEventList.filter((e) => e.time >= since && e.time <= until)
  }

  private procOutput() {
    const live = this.procs.filter((p) => !this.diag.killed.has(p.pid))
    return [
      'TCK|100',
      'PAGE|4096',
      'CPUS|4',
      'MEM|8000000',
      'BTIME|1795600000',
      ...live.map((p) => `A|${procStat(p, p.ticks)}`),
      ...live.map((p) => `B|${procStat(p, p.ticks + p.delta)}`),
      ...live.map((p) => `U|${p.pid}|${p.uid}`),
      'P|0|root',
      'P|1000|lucca',
      ...live.map((p) => `G|${p.pid}|${p.cgroup}`),
      ...live.map((p) => `C|${p.pid}|${p.cmd}`),
    ].join('\n') + '\n'
  }

  private timelineOutput() {
    const now = Date.now()
    const d = (ms: number) => {
      const x = new Date(ms)
      const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][x.getUTCDay()]
      return `${day} ${x.toISOString().slice(0, 10)} ${x.toISOString().slice(11, 19)} UTC`
    }
    const u = (ms: number) => (ms / 1000).toFixed(6)
    const h = 3_600_000
    return [
      'TZ|+0000',
      `BOOT| -2 aaaa ${d(now - 60 * h)} ${d(now - 50 * h)}`,
      `BOOT| -1 bbbb ${d(now - 30 * h)} ${d(now - 26 * h)}`,
      `BOOT|  0 cccc ${d(now - 2 * h)} ${d(now)}`,
      'CLEAN|-1|0',
      'CLEAN|-2|3',
      `K|${u(now - 27 * h)} lab kernel: Out of memory: Killed process 4242 (jellyfin) total-vm:4000000kB`,
      `S|${u(now - 3 * h)} lab systemd[1]: smbd.service: Failed with result 'exit-code'.`,
      `S|${u(now - 3 * h)} lab systemd[1]: docker-abcdef0123456789.scope: Failed with result 'exit-code'.`,
      `APT|${new Date(now - h).toISOString().slice(0, 10)} ${new Date(now - h).toISOString().slice(11, 19)}|101|3|0|apt-get -q -y upgrade`,
    ].join('\n') + '\n'
  }

  private osTask(label: string, args: string[]) {
    this.os.calls.push([label, ...args])
    switch (label) {
      case 'os-status':
        return { code: 0, output: this.os.status.join('\n') + '\n' }
      case 'os-apt-update':
        return { code: 0, output: 'Lendo listas de pacotes...\n' }
      case 'os-upgrade':
      case 'os-reboot':
        return { code: 0, output: '' }
      case 'os-job':
        return { code: 0, output: `ACTIVE|${this.os.jobActive}\n${this.os.jobEnd ? `END|${this.os.jobEnd}\n` : ''}` }
      case 'os-job-log':
        return { code: 0, output: '2026-11-25T19:00:00+00:00 lab apt-get[1]: Setting up openssl\nCAPATAZ-FIM 0\n' }
      case 'svc-list':
        return { code: 0, output: this.os.services.join('\n') + '\n' }
      case 'svc-logs':
        return { code: 0, output: `-- Logs begin --\n2026-11-25T18:59:18+00:00 lab sshd[1]: Accepted publickey for lucca\n` }
      case 'proc-list':
        return { code: 0, output: this.procOutput() }
      case 'proc-one': {
        const p = this.procs.find((x) => x.pid === Number(args[0]) && !this.diag.killed.has(x.pid))
        if (!p) return { code: 0, output: 'GONE|1\n' }
        return { code: 0, output: [`A|${procStat(p, p.ticks)}`, `G|${p.pid}|${p.cgroup}`, `C|${p.pid}|${p.cmd}`, `U|${p.pid}|${p.uid}`, 'P|0|root', 'P|1000|lucca', 'BTIME|1795600000', 'TCK|100'].join('\n') + '\n' }
      }
      case 'proc-kill': {
        const p = this.procs.find((x) => x.pid === Number(args[0]) && !this.diag.killed.has(x.pid))
        if (!p || String(p.start) !== args[1]) return { code: 0, output: 'RESULT|gone-before\n' }
        this.diag.killed.add(p.pid)
        this.diag.signals.push(`${args[2]}:${p.pid}`)
        return { code: 0, output: 'RESULT|gone\n' }
      }
      case 'net-status':
        return { code: 0, output: this.diag.net.join('\n') + '\n' }
      case 'net-test': {
        const [kind, target, port] = args
        this.diag.tests.push([kind!, target!, port ?? ''])
        if (target === 'falha.invalid') return { code: 1, output: kind === 'ping' ? '3 packets transmitted, 0 received, 100% packet loss, time 2003ms\n' : 'curl: (6) Could not resolve host\n' }
        if (kind === 'ping') return { code: 0, output: '3 packets transmitted, 3 received, 0% packet loss, time 2003ms\nrtt min/avg/max/mdev = 11.1/12.5/14.0/1.1 ms\n' }
        if (kind === 'dns') return { code: 0, output: '104.16.1.1      STREAM ' + target + '\n104.16.1.1      DGRAM\nRC|0\n' }
        if (kind === 'http') return { code: 0, output: 'HTTP|200|0.231|104.16.1.1\n' }
        return { code: 0, output: 'TCP|open|12\n' }
      }
      case 'diag':
        return { code: 0, output: this.diag.report.join('\n') + '\n' }
      case 'timeline':
        return { code: 0, output: this.timelineOutput() }
      case 'os-cleanup-size':
        return { code: 0, output: 'JOURNAL|2.1G\nAPT|400000\n' }
      case 'os-cleanup':
        this.diag.cleanups.push(args[0]!)
        return { code: 0, output: args[0] === 'journal' ? 'Vacuuming done, freed 1.6G of archived journals from /var/log/journal.\n' : 'FREED|409600000\n' }
      case 'svc-action':
        if (this.os.failAction) return { code: 1, output: `${this.os.failAction}\nACTIVE|failed\nENABLED|enabled\n` }
        return { code: 0, output: `ACTIVE|${args[1] === 'stop' ? 'inactive' : 'active'}\nENABLED|${args[1] === 'disable' ? 'disabled' : 'enabled'}\n` }
    }
    return { code: 127, output: `tarefa do host desconhecida: ${label}` }
  }

  /** "Disco do servidor" dos testes: o que o auxiliar vê em /host (ou nos binds de escrita). */
  hostRoot: string | null = null
  private local(containerPath: string, binds: string[]) {
    for (const b of binds) {
      const [src, dst] = b.split(':')
      if (containerPath === dst || containerPath.startsWith(`${dst}/`)) {
        const rest = containerPath.slice(dst!.length)
        return `${this.hostRoot}${src === '/' ? '' : src}${rest}`.replace(/\/+$/, '') || this.hostRoot!
      }
    }
    throw new Error(`fora dos binds: ${containerPath}`)
  }
  private async hostTask(spec: import('../src/docker/host.js').TaskSpec) {
    const fs = await import('node:fs')
    const script = spec.cmd[2]!
    const args = spec.cmd.slice(4)
    const binds = spec.binds ?? []
    const kind = (st: import('node:fs').Stats) => (st.isSymbolicLink() ? 'symbolic link' : st.isDirectory() ? 'directory' : st.isFile() ? 'regular file' : 'fifo')
    const line = (st: import('node:fs').Stats, name?: string) =>
      `${kind(st)}|${st.size}|${Math.floor(st.mtimeMs / 1000)}|${(st.mode & 0o7777).toString(8)}|${st.uid}|${st.gid}${name !== undefined ? `|${name}` : ''}`
    try {
      if (script.startsWith('cd --')) {
        const dir = this.local(args[0]!, binds)
        if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { code: 3, output: 'CAPATAZ:nodir\n' }
        return { code: 0, output: fs.readdirSync(dir).map((n) => line(fs.lstatSync(`${dir}/${n}`), n)).join('\n') + '\n' }
      }
      if (script.startsWith('stat -c')) {
        const p = this.local(args[0]!, binds)
        let st: import('node:fs').Stats | null = null
        try {
          st = fs.lstatSync(p)
        } catch {
          // não existe
        }
        return st ? { code: 0, output: line(st) + '\n' } : { code: 0, output: 'CAPATAZ:none\n' }
      }
      const w = (pre: string, name: string) => this.local(`${pre}/${name}`, binds)
      if (script.startsWith('mkdir')) return (fs.mkdirSync(w('/w', args[0]!)), { code: 0, output: '' })
      if (script.startsWith('rm -rf')) return (fs.rmSync(w('/w', args[0]!), { recursive: true, force: true }), { code: 0, output: '' })
      if (script.startsWith('mv')) return (fs.renameSync(w('/a', args[0]!), w('/b', args[1]!)), { code: 0, output: '' })
      if (script.startsWith('cp -a')) return (fs.cpSync(w('/a', args[0]!), w('/b', args[1]!), { recursive: true }), { code: 0, output: '' })
    } catch (err) {
      return { code: 1, output: err instanceof Error ? err.message : String(err) }
    }
    return { code: 127, output: 'script desconhecido' }
  }
  async taskArchive(spec: Omit<import('../src/docker/host.js').TaskSpec, 'cmd'>, path: string) {
    const { spawn } = await import('node:child_process')
    const { dirname, basename } = await import('node:path')
    const p = this.local(path, spec.binds ?? [])
    const tar = spawn('tar', ['--format', 'ustar', '-cf', '-', '-C', dirname(p), basename(p)], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
    return { stream: tar.stdout as Readable, done: async () => {} }
  }

  async taskPut(spec: Omit<import('../src/docker/host.js').TaskSpec, 'cmd'>, path: string, tarStream: Readable) {
    const { spawn } = await import('node:child_process')
    const dir = this.local(path, spec.binds ?? [])
    const tar = spawn('tar', ['-xf', '-', '-C', dir])
    tarStream.pipe(tar.stdin)
    await new Promise<void>((resolve, reject) => {
      tarStream.on('error', reject)
      tar.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar saiu com ${code}`))))
    })
  }

  async mounts() {
    return this.mountList
  }

  async pruneImages() {
    this.pruned++
    return { removed: 2, reclaimedBytes: 1_000_000 }
  }
}

type FakeProc = { pid: number; name: string; ppid: number; ticks: number; delta: number; start: number; rss: number; uid: number; cgroup: string; cmd: string }
const procStat = (p: FakeProc, ticks: number) => `${p.pid} (${p.name}) S ${p.ppid} 1 1 0 -1 0 0 0 0 0 ${ticks} 0 0 0 20 0 1 0 ${p.start} 0 ${p.rss}`
