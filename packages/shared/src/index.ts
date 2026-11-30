// Contrato entre o core e a web: papéis, permissões, catálogo de operações e formatos de dados.
// Toda operação existe aqui uma única vez; REST (e, na Fase 5, MCP) são gerados a partir dela.
import { z } from 'zod'

// --- Servidores ---------------------------------------------------------------

/** Na Fase 1 só existe o servidor local; o id já viaja em tudo para o multi-servidor da Fase 6. */
export const LOCAL_HOST_ID = 'local'
/** Binding de papel válido para todos os servidores. */
export const ALL_HOSTS = '*'

// --- Papéis e permissões ------------------------------------------------------

export const ROLES = ['admin', 'operator', 'viewer'] as const
export const Role = z.enum(ROLES)
export type Role = z.infer<typeof Role>

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  operator: 'Operador',
  viewer: 'Leitor',
}

export const PERMISSIONS = [
  'containers.read',
  'logs.read',
  'system.read',
  'metrics.read',
  'containers.control',
  'terminal.open',
  'audit.read.own',
  'audit.read.all',
  'users.manage',
  'stacks.read',
  'stacks.write',
  'system.write',
  'files.read',
  'files.write',
] as const
export type Permission = (typeof PERMISSIONS)[number]

const VIEWER: Permission[] = ['containers.read', 'logs.read', 'system.read', 'metrics.read', 'stacks.read']
const OPERATOR: Permission[] = [
  ...VIEWER,
  'containers.control',
  'terminal.open',
  'audit.read.own',
  'stacks.write',
  'files.read',
  'files.write',
]

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  viewer: VIEWER,
  operator: OPERATOR,
  // system.write: limpezas e remoções (sempre com confirmação).
  admin: [...OPERATOR, 'audit.read.all', 'users.manage', 'system.write'],
}

/** Ordem de poder: usado para limitar tokens e escolher o maior papel entre bindings. */
export const ROLE_RANK: Record<Role, number> = { viewer: 0, operator: 1, admin: 2 }

export const RoleBinding = z.object({
  hostId: z.string(),
  role: Role,
})
export type RoleBinding = z.infer<typeof RoleBinding>

// --- Risco ----------------------------------------------------------------------

export const RISKS = ['read', 'change', 'destructive', 'forbidden'] as const
export type Risk = (typeof RISKS)[number]

// --- Entidades ------------------------------------------------------------------

export const ContainerPort = z.object({
  ip: z.string(),
  publicPort: z.number(),
  privatePort: z.number(),
  type: z.string(),
})

export const Health = z.enum(['healthy', 'unhealthy', 'starting', 'none'])

export const ContainerSummary = z.object({
  id: z.string(),
  name: z.string(),
  image: z.string(),
  state: z.string(),
  status: z.string(),
  health: Health,
  stack: z.string().nullable(),
  ports: z.array(ContainerPort),
  protected: z.boolean(),
  createdAt: z.number(),
})
export type ContainerSummary = z.infer<typeof ContainerSummary>

export const ContainerMount = z.object({
  type: z.string(),
  name: z.string().nullable(),
  source: z.string(),
  destination: z.string(),
  rw: z.boolean(),
})

export const ContainerDetail = ContainerSummary.extend({
  command: z.string(),
  restartPolicy: z.string(),
  startedAt: z.string().nullable(),
  networkMode: z.string(),
  privileged: z.boolean(),
  /** Valores sempre mascarados; só os nomes são úteis aqui. */
  env: z.array(z.object({ key: z.string(), value: z.string() })),
  mounts: z.array(ContainerMount),
  networks: z.array(z.string()),
  labels: z.record(z.string(), z.string()),
})
export type ContainerDetail = z.infer<typeof ContainerDetail>

export const ContainerStats = z.object({
  cpuPercent: z.number(),
  memUsedBytes: z.number(),
  memLimitBytes: z.number(),
  netRxBytes: z.number(),
  netTxBytes: z.number(),
  pids: z.number(),
})
export type ContainerStats = z.infer<typeof ContainerStats>

export const ImageSummary = z.object({
  id: z.string(),
  /** Id completo (sha256:...), para remover e comparar com os pontos de volta. */
  fullId: z.string().optional(),
  tags: z.array(z.string()),
  sizeBytes: z.number(),
  createdAt: z.number(),
  containers: z.number(),
})
export type ImageSummary = z.infer<typeof ImageSummary>

export const VolumeSummary = z.object({
  name: z.string(),
  driver: z.string(),
  mountpoint: z.string(),
  createdAt: z.string().nullable(),
  anonymous: z.boolean(),
  usedBy: z.array(z.string()),
})
export type VolumeSummary = z.infer<typeof VolumeSummary>

export const NetworkSummary = z.object({
  id: z.string(),
  name: z.string(),
  driver: z.string(),
  scope: z.string(),
  internal: z.boolean(),
  containers: z.array(z.string()),
})
export type NetworkSummary = z.infer<typeof NetworkSummary>

export const HostInfo = z.object({
  hostId: z.string(),
  hostname: z.string(),
  os: z.string(),
  kernel: z.string(),
  arch: z.string(),
  cpus: z.number(),
  memTotalBytes: z.number(),
  dockerVersion: z.string(),
  containersRunning: z.number(),
  containersStopped: z.number(),
  images: z.number(),
})
export type HostInfo = z.infer<typeof HostInfo>

export const DiskUsage = z.object({
  label: z.string(),
  usedBytes: z.number(),
  totalBytes: z.number(),
})

export const HostMetricsSample = z.object({
  ts: z.number(),
  cpuPercent: z.number(),
  memUsedBytes: z.number(),
  memTotalBytes: z.number(),
  load1: z.number(),
  disks: z.array(DiskUsage),
})
export type HostMetricsSample = z.infer<typeof HostMetricsSample>

export const HostMetrics = z.object({
  intervalMs: z.number(),
  samples: z.array(HostMetricsSample),
})
export type HostMetrics = z.infer<typeof HostMetrics>

// --- Usuários, sessão, auditoria ---------------------------------------------

export const Username = z
  .string()
  .min(3)
  .max(32)
  .regex(/^[a-z0-9._-]+$/, 'use letras minúsculas, números, ponto, hífen ou _')
export const Password = z.string().min(12, 'mínimo de 12 caracteres').max(256)

export const User = z.object({
  id: z.number(),
  username: z.string(),
  roles: z.array(RoleBinding),
  createdAt: z.number(),
  lastLoginAt: z.number().nullable(),
})
export type User = z.infer<typeof User>

export const Me = z.object({
  id: z.number(),
  username: z.string(),
  roles: z.array(RoleBinding),
  /** Permissões efetivas no servidor local. */
  permissions: z.array(z.enum(PERMISSIONS)),
})
export type Me = z.infer<typeof Me>

export const LoginInput = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(256) })
export const SetupInput = z.object({ code: z.string().min(1).max(64), username: Username, password: Password })
export const SetupStatus = z.object({ needed: z.boolean() })

export const CreateUserInput = z.object({ username: Username, password: Password, role: Role })
export const UpdateUserInput = z.object({ role: Role.optional(), password: Password.optional() })
/** Trocar a própria senha: exige a atual. As outras sessões do usuário caem. */
export const ChangePasswordInput = z.object({ current: z.string().min(1).max(256), next: Password })

/** Sessão aberta no painel. O id é um pedaço do hash (o token nunca sai do cookie). */
export const SessionInfo = z.object({
  id: z.string(),
  userId: z.number(),
  username: z.string(),
  createdAt: z.number(),
  lastSeen: z.number(),
  expiresAt: z.number(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  current: z.boolean(),
})
export type SessionInfo = z.infer<typeof SessionInfo>

export const Decision = z.enum(['allow', 'deny', 'error'])
export const Channel = z.enum(['ui', 'mcp', 'system'])

export const AuditEvent = z.object({
  id: z.number(),
  ts: z.number(),
  hostId: z.string(),
  userId: z.number().nullable(),
  username: z.string().nullable(),
  channel: Channel,
  operation: z.string(),
  target: z.string().nullable(),
  decision: Decision,
  error: z.string().nullable(),
  durationMs: z.number().nullable(),
  input: z.unknown(),
})
export type AuditEvent = z.infer<typeof AuditEvent>

// --- Stacks (Fase 2) -------------------------------------------------------------

/** Nome de stack = pasta dentro da raiz de stacks. */
export const StackName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_.-]{0,62}$/, 'use letras minúsculas, números, ponto, hífen ou _')

export const Commit = z.object({
  hash: z.string(),
  message: z.string(),
  author: z.string(),
  at: z.number(),
})
export type Commit = z.infer<typeof Commit>

export const ComposeIssue = z.object({
  /** danger: precisa de confirmação ao ser introduzido; warning: só aviso. */
  level: z.enum(['danger', 'warning']),
  service: z.string().nullable(),
  message: z.string(),
})
export type ComposeIssue = z.infer<typeof ComposeIssue>

export const StackSummary = z.object({
  name: z.string(),
  /** Nome do projeto compose (label com.docker.compose.project). */
  project: z.string(),
  dir: z.string(),
  composeFile: z.string(),
  /** Base dos caminhos relativos e do .env (pode ser outra pasta, ex.: /opt/homeassistant-stack). */
  projectDirectory: z.string(),
  services: z.array(z.string()),
  running: z.number(),
  total: z.number(),
  lastCommit: Commit.nullable(),
  issues: z.array(ComposeIssue),
})
export type StackSummary = z.infer<typeof StackSummary>

export const StackDetail = StackSummary.extend({
  compose: z.string(),
  /** true quando o papel não pode editar: segredos do compose vêm mascarados. */
  composeRedacted: z.boolean(),
  history: z.array(Commit),
})
export type StackDetail = z.infer<typeof StackDetail>

export const ImportCandidate = z.object({
  project: z.string(),
  /** in-place: o compose já está na raiz e só passa a ser versionado; copy: o compose é copiado para a raiz. */
  kind: z.enum(['in-place', 'copy']),
  composeFile: z.string(),
  targetDir: z.string(),
  projectDirectory: z.string(),
  running: z.number(),
  services: z.array(z.string()),
  note: z.string().nullable(),
})
export type ImportCandidate = z.infer<typeof ImportCandidate>

export const ComposeCheck = z.object({
  valid: z.boolean(),
  errors: z.array(z.string()),
  issues: z.array(ComposeIssue),
  /** Diff unificado entre o compose atual e o proposto. */
  diff: z.string(),
  /** Itens perigosos que a mudança introduz (exigem confirmação ao salvar). */
  introducedDangers: z.array(z.string()),
})
export type ComposeCheck = z.infer<typeof ComposeCheck>

export const StackChangeResult = z.object({
  commit: Commit.nullable(),
  /** Saída do docker compose (pull/up), sem segredos. */
  output: z.string(),
})
export type StackChangeResult = z.infer<typeof StackChangeResult>

// --- Apps e deploy (Fase 3) ----------------------------------------------------------

/** Onde a porta do app fica acessível: só no servidor, no Tailscale, ou em todas as interfaces (LAN + IPv6). */
export const PortBind = z.enum(['local', 'tailscale', 'all'])
export type PortBind = z.infer<typeof PortBind>

export const AppPort = z.object({
  container: z.number().int().min(1).max(65535),
  host: z.number().int().min(1).max(65535),
  bind: PortBind.default('tailscale'),
  protocol: z.enum(['tcp', 'udp']).default('tcp'),
})
export type AppPort = z.infer<typeof AppPort>

export const AppEnvVar = z.object({
  key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'nome de variável inválido').max(128),
  /** Ausente com generate=true: o servidor gera um valor forte. */
  value: z.string().max(10_000).optional(),
  generate: z.boolean().optional(),
  /** Segredo: o valor fica só no .env do servidor e volta mascarado. */
  secret: z.boolean().default(false),
})
export type AppEnvVar = z.infer<typeof AppEnvVar>

export const AppVolume = z.object({
  target: z.string().regex(/^\/[^\0:]*$/, 'caminho absoluto dentro do container').max(255),
  /** volume: volume nomeado do Docker; dir: pasta dentro do stack (./data/...). */
  kind: z.enum(['volume', 'dir']).default('volume'),
})
export type AppVolume = z.infer<typeof AppVolume>

export const AppSource = z.discriminatedUnion('type', [
  z.object({ type: z.literal('image'), image: z.string().min(1).max(255) }),
  z.object({
    type: z.literal('git'),
    /** https://github.com/dono/repo(.git) para público, git@github.com:dono/repo.git com deploy key. */
    url: z.string().min(1).max(500),
    branch: z.string().min(1).max(200).default('main'),
    context: z.string().max(200).default('.'),
    dockerfile: z.string().max(200).default('Dockerfile'),
    /** Deploy sozinho quando a branch ganhar commit novo (o servidor consulta o repositório a cada 2 min). */
    autoDeploy: z.boolean().default(false),
  }),
  z.object({
    type: z.literal('upload'),
    uploadId: z.string().uuid(),
    context: z.string().max(200).default('.'),
    dockerfile: z.string().max(200).default('Dockerfile'),
  }),
  z.object({ type: z.literal('compose'), compose: z.string().min(1).max(200_000) }),
])
export type AppSource = z.infer<typeof AppSource>

export const AppSpec = z.object({
  name: StackName,
  source: AppSource,
  env: z.array(AppEnvVar).max(200).default([]),
  ports: z.array(AppPort).max(50).default([]),
  volumes: z.array(AppVolume).max(50).default([]),
  memoryMb: z.number().int().min(16).max(262_144).optional(),
  cpus: z.number().min(0.1).max(128).optional(),
})
export type AppSpec = z.infer<typeof AppSpec>

/** Modelo de app pronto (versão fixa, portas fora de 3000/8080, segredos gerados). */
export const AppTemplate = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  website: z.string(),
  notes: z.array(z.string()),
  spec: AppSpec,
})
export type AppTemplate = z.input<typeof AppTemplate>

export const DeploymentStatus = z.enum(['queued', 'building', 'starting', 'healthy', 'failed'])
export type DeploymentStatus = z.infer<typeof DeploymentStatus>

export const Deployment = z.object({
  id: z.string(),
  app: z.string(),
  status: DeploymentStatus,
  /** push: deploy automático porque a branch ganhou commit novo. */
  reason: z.enum(['create', 'redeploy', 'env', 'push']),
  /** Commit do código (fonte git) ou id do upload. */
  sourceRef: z.string().nullable(),
  imageTag: z.string().nullable(),
  requestedBy: z.string(),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
  error: z.string().nullable(),
})
export type Deployment = z.infer<typeof Deployment>

export const DeploymentLog = z.object({
  deployment: Deployment,
  log: z.string(),
  /** Passe de volta em `offset` para receber só o que veio depois. */
  offset: z.number(),
  done: z.boolean(),
})
export type DeploymentLog = z.infer<typeof DeploymentLog>

export const AppSummary = z.object({
  name: z.string(),
  sourceType: z.enum(['image', 'git', 'upload', 'compose']),
  sourceLabel: z.string(),
  urls: z.array(z.string()),
  running: z.number(),
  total: z.number(),
  lastDeployment: Deployment.nullable(),
})
export type AppSummary = z.infer<typeof AppSummary>

export const AppDetail = AppSummary.extend({
  /** Spec com valores de segredos mascarados. */
  spec: AppSpec,
  deployments: z.array(Deployment),
  /** Chave pública para colar no GitHub (Settings → Deploy keys), quando a fonte é git por SSH. */
  deployKey: z.string().nullable(),
})
export type AppDetail = z.infer<typeof AppDetail>

export const AppPreview = z.object({
  compose: z.string(),
  valid: z.boolean(),
  errors: z.array(z.string()),
  issues: z.array(ComposeIssue),
})
export type AppPreview = z.infer<typeof AppPreview>

// --- Explorador de arquivos (Fase 4) -------------------------------------------------

export const FileRoot = z.object({
  id: z.string(),
  label: z.string(),
  path: z.string(),
  /** rw: Operador e Admin escrevem; admin: só Admin escreve; ro: ninguém escreve. */
  mode: z.enum(['rw', 'admin', 'ro']),
  writable: z.boolean(),
})
export type FileRoot = z.infer<typeof FileRoot>

/** Caminho relativo à raiz, com "/" e sem "..". */
export const RelPath = z.string().max(4096).refine((p) => !p.split('/').includes('..') && !p.includes('\0'), 'caminho inválido')

export const FileEntry = z.object({
  name: z.string(),
  type: z.enum(['file', 'dir', 'symlink', 'other']),
  size: z.number(),
  mtime: z.number(),
  mode: z.string(),
  uid: z.number(),
  gid: z.number(),
  /** Link que aponta para fora da raiz: aparece, mas não é seguido. */
  outside: z.boolean(),
})
export type FileEntry = z.infer<typeof FileEntry>

export const FileListing = z.object({
  root: z.string(),
  path: z.string(),
  entries: z.array(FileEntry),
  /** Containers que montam esta pasta (ou uma pasta acima dela). */
  usedBy: z.array(z.object({ container: z.string(), running: z.boolean(), destination: z.string() })),
})
export type FileListing = z.infer<typeof FileListing>

export const FileContent = z.object({
  path: z.string(),
  size: z.number(),
  mtime: z.number(),
  /** Para detectar conflito ao salvar. */
  etag: z.string(),
  binary: z.boolean(),
  /** Vazio quando binário ou grande demais (> 1 MB). */
  content: z.string(),
  truncated: z.boolean(),
})
export type FileContent = z.infer<typeof FileContent>

export const TrashItem = z.object({
  id: z.number(),
  root: z.string(),
  originalPath: z.string(),
  sizeBytes: z.number(),
  deletedBy: z.string(),
  deletedAt: z.number(),
  expiresAt: z.number(),
})
export type TrashItem = z.infer<typeof TrashItem>

// --- Tokens de API / MCP (Fase 5) -------------------------------------------------------

export const ApiToken = z.object({
  id: z.number(),
  name: z.string(),
  /** Teto de papel do token: o efetivo é o menor entre este e o do usuário. */
  roleCap: Role,
  username: z.string(),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
  revokedAt: z.number().nullable(),
})
export type ApiToken = z.infer<typeof ApiToken>

export const CreateTokenInput = z.object({ name: z.string().min(1).max(64), roleCap: Role.default('operator') })
/** O valor do token só aparece uma vez, na criação. */
export const CreatedToken = ApiToken.extend({ token: z.string() })
export type CreatedToken = z.infer<typeof CreatedToken>

export const ConfirmationStatus = z.object({
  id: z.string(),
  operation: z.string(),
  status: z.enum(['pending', 'approved', 'cancelled', 'expired', 'failed']),
  error: z.string().nullable(),
  result: z.unknown(),
})
export type ConfirmationStatus = z.infer<typeof ConfirmationStatus>

// --- Alertas (Fase 7) -------------------------------------------------------------------

/**
 * Atualizações disponíveis, por serviço. `digest`: a mesma tag aponta para uma build nova (latest, stable…).
 * `newTag`: existe versão mais nova do mesmo jeito da tag fixa atual (10.10.7 → 10.11.2); `major` se muda o primeiro número.
 */
export const ImageUpdate = z.object({
  image: z.string(),
  containers: z.array(z.string()),
  stack: z.string().nullable().default(null),
  service: z.string().nullable().default(null),
  digest: z.boolean().default(false),
  newTag: z.string().nullable().default(null),
  major: z.boolean().default(false),
  /** Mais nova sem mudar o primeiro número (quando newTag é versão maior, pode existir uma menor segura). */
  minorTag: z.string().nullable().default(null),
})
export type ImageUpdate = z.infer<typeof ImageUpdate>
export const ImageUpdates = z.object({ checkedAt: z.number().nullable(), updates: z.array(ImageUpdate), errors: z.array(z.string()).default([]) })
export type ImageUpdates = z.infer<typeof ImageUpdates>

// --- Cópia dos dados antes de atualizar ------------------------------------------------

const SnapshotMount = z.object({ container: z.string(), source: z.string(), destination: z.string(), kind: z.enum(['bind', 'volume']) })
export const SnapshotPlan = z.object({
  stack: z.string(),
  included: z.array(SnapshotMount.extend({ bytes: z.number().nullable() })),
  excluded: z.array(SnapshotMount.extend({ why: z.string() })),
  totalBytes: z.number(),
  freeBytes: z.number().nullable(),
  maxBytes: z.number(),
  /** Pastas extras escolhidas (stack.snapshot_include). */
  extraPaths: z.array(z.string()).default([]),
})
export type SnapshotPlan = z.infer<typeof SnapshotPlan>
export const SnapshotInfo = z.object({
  id: z.string(),
  stack: z.string(),
  createdAt: z.number(),
  reason: z.string(),
  by: z.string(),
  items: z.array(SnapshotMount.extend({ file: z.string(), bytes: z.number() })),
  totalBytes: z.number(),
})
export type SnapshotInfo = z.infer<typeof SnapshotInfo>
const SnapshotId = z.string().regex(/^[\w-]{6,64}$/)

export const AutoUpdateMode = z.enum(['off', 'build', 'minor'])
export type AutoUpdateMode = z.infer<typeof AutoUpdateMode>
export const AutoUpdateReport = z.object({
  day: z.string(),
  at: z.number(),
  /** Motivo de não ter atualizado nada (ex.: backup atrasado). */
  skipped: z.string().nullable(),
  results: z.array(
    z.object({ stack: z.string(), service: z.string().nullable(), change: z.string(), ok: z.boolean().nullable(), message: z.string().nullable() }),
  ),
})
export type AutoUpdateReport = z.infer<typeof AutoUpdateReport>

// --- Espaço em disco ------------------------------------------------------------------

/** Pacote do sistema com versão nova no apt. */
export const OsPackage = z.object({
  name: z.string(),
  version: z.string(),
  from: z.string(),
  /** Repositório (ex.: resolute-updates, resolute-security). */
  repo: z.string(),
  security: z.boolean(),
})
export type OsPackage = z.infer<typeof OsPackage>

/** Atualização do sistema rodando no servidor como unidade do systemd (sobrevive a o Docker reiniciar). */
export const OsJob = z.object({
  unit: z.string(),
  kind: z.literal('upgrade'),
  startedAt: z.number(),
  startedBy: z.string(),
  state: z.enum(['running', 'ok', 'failed', 'interrupted']),
  exitCode: z.number().nullable(),
  finishedAt: z.number().nullable(),
})
export type OsJob = z.infer<typeof OsJob>

export const OsStatus = z.object({
  checkedAt: z.number(),
  hostname: z.string(),
  os: z.string(),
  kernel: z.string(),
  uptimeSec: z.number(),
  rebootRequired: z.boolean(),
  /** Pacotes que pediram o reinício (kernel, libc…). */
  rebootPackages: z.array(z.string()),
  /** Última vez que a lista de pacotes foi baixada (apt update). */
  listsUpdatedAt: z.number().nullable(),
  packages: z.array(OsPackage),
  securityCount: z.number(),
  /** unattended-upgrades instala as de segurança sozinho todo dia. */
  unattended: z.boolean(),
  /** apt/dpkg rodando agora (outra instalação em andamento). */
  busy: z.boolean(),
  job: OsJob.nullable(),
})
export type OsStatus = z.infer<typeof OsStatus>

export const SystemService = z.object({
  unit: z.string(),
  description: z.string(),
  load: z.string(),
  active: z.string(),
  sub: z.string(),
  /** enabled/disabled/static/masked… (null quando o systemd não informa). */
  enabled: z.string().nullable(),
  /** Mexer nele pede confirmação (rede, Docker, acesso, systemd). */
  critical: z.boolean(),
  /** Parar ou desligar corta o acesso ao servidor ou ao painel: recusado. */
  lifeline: z.boolean(),
})
export type SystemService = z.infer<typeof SystemService>

/** Nome de unidade de serviço do systemd (validado: vai como argumento para o systemctl no host). */
export const ServiceUnit = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9@._:\\-]*\.service$/, 'nome de serviço inválido (ex.: ssh.service)')

// ── Resolver problemas do servidor: processos, rede, diagnóstico e linha do tempo ──

export const ProcessInfo = z.object({
  pid: z.number(),
  ppid: z.number(),
  user: z.string(),
  /** % de um núcleo no último segundo (como o top: 200 = dois núcleos cheios). */
  cpu: z.number(),
  /** % da RAM total. */
  mem: z.number(),
  rssBytes: z.number(),
  startedAt: z.number(),
  /** Marca de início do kernel: com o pid, identifica o processo (o pid pode ser reaproveitado). */
  start: z.number(),
  state: z.string(),
  name: z.string(),
  /** Linha de comando (só para quem administra: pode ter senha em argumento). */
  args: z.string().nullable(),
  owner: z.object({ kind: z.enum(['container', 'service', 'kernel', 'other']), name: z.string() }),
  /** Encerrar pelo painel é recusado (kernel, init, acesso ao servidor, o próprio Capataz). */
  protected: z.boolean(),
})
export type ProcessInfo = z.infer<typeof ProcessInfo>

export const ProcessList = z.object({
  at: z.number(),
  cpus: z.number(),
  memTotalBytes: z.number(),
  total: z.number(),
  processes: z.array(ProcessInfo),
})
export type ProcessList = z.infer<typeof ProcessList>

export const NetListener = z.object({
  proto: z.enum(['tcp', 'udp']),
  address: z.string(),
  port: z.number(),
  process: z.string().nullable(),
  pid: z.number().nullable(),
  /** local: só no próprio servidor; tailscale: só pela VPN; lan: rede de casa; all: todas as interfaces. */
  exposure: z.enum(['local', 'tailscale', 'lan', 'all']),
  container: z.string().nullable(),
  service: z.string().nullable(),
  warning: z.string().nullable(),
})
export type NetListener = z.infer<typeof NetListener>

export const NetStatus = z.object({
  at: z.number(),
  interfaces: z.array(z.object({ name: z.string(), state: z.string(), addresses: z.array(z.string()) })),
  defaultRoute: z.string().nullable(),
  listeners: z.array(NetListener),
  firewall: z.object({ tool: z.enum(['ufw', 'nftables', 'none']), active: z.boolean(), rules: z.array(z.string()) }),
  tailscale: z
    .object({
      running: z.boolean(),
      hostname: z.string(),
      ips: z.array(z.string()),
      peersOnline: z.number(),
      peersTotal: z.number(),
      peers: z.array(z.object({ name: z.string(), ip: z.string(), os: z.string(), online: z.boolean(), lastSeen: z.number().nullable() })),
    })
    .nullable(),
})
export type NetStatus = z.infer<typeof NetStatus>

export const NetTestInput = z.object({
  kind: z.enum(['ping', 'dns', 'http', 'tcp']),
  /** Nome ou IP (ping, dns, tcp) ou URL http(s) (http). Vai como argumento, nunca colado em comando. */
  target: z
    .string()
    .min(1)
    .max(300)
    .regex(/^(https?:\/\/)?[A-Za-z0-9._:\-\[\]]+(\/[^\s'"`$\\]*)?$/, 'endereço inválido')
    .refine((t) => !t.startsWith('-'), 'endereço inválido'),
  port: z.number().int().min(1).max(65535).optional(),
})
export const NetTestResult = z.object({ ok: z.boolean(), summary: z.string(), ms: z.number().nullable(), output: z.array(z.string()) })
export type NetTestResult = z.infer<typeof NetTestResult>

export const DiagFix = z.object({ op: z.string(), input: z.record(z.string(), z.unknown()), label: z.string() })
export const DiagCheck = z.object({
  id: z.string(),
  area: z.enum(['disco', 'memoria', 'cpu', 'kernel', 'servicos', 'containers', 'rede', 'tempo', 'backup', 'sistema']),
  title: z.string(),
  status: z.enum(['ok', 'warn', 'crit', 'unknown']),
  detail: z.string(),
  /** O que fazer, em português, quando não está ok. */
  hint: z.string().nullable(),
  link: z.string().nullable(),
  fix: DiagFix.nullable(),
})
export type DiagCheck = z.infer<typeof DiagCheck>
export const DiagReport = z.object({
  at: z.number(),
  durationMs: z.number(),
  checks: z.array(DiagCheck),
  summary: z.object({ ok: z.number(), warn: z.number(), crit: z.number(), unknown: z.number() }),
})
export type DiagReport = z.infer<typeof DiagReport>

export const TimelineEvent = z.object({
  ts: z.number(),
  kind: z.enum(['boot', 'shutdown', 'oom', 'kernel', 'container', 'service', 'update', 'action', 'alert', 'backup']),
  severity: z.enum(['info', 'warn', 'crit']),
  title: z.string(),
  detail: z.string().nullable(),
  link: z.string().nullable(),
})
export type TimelineEvent = z.infer<typeof TimelineEvent>
export const Timeline = z.object({
  from: z.number(),
  to: z.number(),
  events: z.array(TimelineEvent),
  /** Fontes consultadas; uma que falhou não derruba as outras. */
  sources: z.array(z.object({ name: z.string(), ok: z.boolean(), error: z.string().nullable() })),
})
export type Timeline = z.infer<typeof Timeline>

export const DiskReport = z.object({
  images: z.array(
    z.object({
      id: z.string(),
      tags: z.array(z.string()),
      sizeBytes: z.number(),
      containers: z.number(),
      /** Stacks que guardam esta imagem como ponto de volta (capataz.lock.json). */
      rollbackFor: z.array(z.string()),
    }),
  ),
  volumes: z.array(
    z.object({ name: z.string(), sizeBytes: z.number().nullable(), containers: z.array(z.string()), stack: z.string().nullable(), protected: z.boolean() }),
  ),
  buildCacheBytes: z.number().nullable(),
  buildCacheReclaimableBytes: z.number().nullable(),
  /** Tamanho das pastas montadas nos containers (medido sob demanda, pode demorar em mídia). */
  scan: z
    .object({
      at: z.number(),
      items: z.array(z.object({ source: z.string(), bytes: z.number().nullable(), containers: z.array(z.string()), stacks: z.array(z.string()) })),
    })
    .nullable(),
})
export type DiskReport = z.infer<typeof DiskReport>

// --- Endereços HTTPS dos apps ---------------------------------------------------------

export const AppRoute = z.object({
  stack: z.string(),
  /** Nome curto: vira <nome>.<domínio>. */
  host: z.string(),
  port: z.number(),
  fqdn: z.string(),
  url: z.string(),
  upstream: z.string(),
})
export type AppRoute = z.infer<typeof AppRoute>

export const AlertRule = z.enum([
  'container_unhealthy',
  'container_restarting',
  'container_died',
  'disk_full',
  'memory_high',
  'deploy_failed',
  'host_offline',
  'backup_failed',
  'backup_late',
  'image_update',
  'stacks_push_failed',
  'os_security_updates',
  'os_reboot_required',
  'os_upgrade_failed',
])
export type AlertRule = z.infer<typeof AlertRule>

export const Alert = z.object({
  key: z.string(),
  hostId: z.string(),
  rule: AlertRule,
  target: z.string().nullable(),
  /** info: não vai para o Telegram na hora (entra no relatório semanal). */
  severity: z.enum(['critical', 'warning', 'info']),
  message: z.string(),
  status: z.enum(['firing', 'resolved']),
  firstSeen: z.number(),
  lastSeen: z.number(),
  resolvedAt: z.number().nullable(),
})
export type Alert = z.infer<typeof Alert>

export const AlertsInfo = z.object({
  alerts: z.array(Alert),
  /** Telegram configurado (token + chats) no servidor. */
  telegram: z.boolean(),
  thresholds: z.object({ diskPercent: z.number(), memoryPercent: z.number() }),
  /** Situação do Backrest, pelos ganchos que gravam em CAPATAZ_BACKUP_STATUS_DIR (null: não configurado). */
  backup: z
    .object({ lastOk: z.number().nullable(), lastError: z.number().nullable(), lastWarning: z.number().nullable(), maxAgeHours: z.number() })
    .nullable()
    .optional(),
  imageUpdates: ImageUpdates.optional(),
  /** Cópia do repo de stacks num remoto privado (CAPATAZ_STACKS_REMOTE). */
  stacksRemote: z
    .object({
      url: z.string(),
      publicKey: z.string().nullable(),
      lastPushAt: z.number().nullable(),
      lastSha: z.string().nullable(),
      ok: z.boolean().nullable(),
      error: z.string().nullable(),
    })
    .nullable()
    .optional(),
})
export type AlertsInfo = z.infer<typeof AlertsInfo>

// --- Vários servidores (Fase 6) ------------------------------------------------------------

export const HostSummary = z.object({
  id: z.string(),
  name: z.string(),
  /** O próprio servidor onde o painel roda. */
  local: z.boolean(),
  url: z.string().nullable(),
  status: z.enum(['online', 'offline', 'unknown']),
  version: z.string().nullable(),
  lastSeen: z.number().nullable(),
  lastError: z.string().nullable(),
  containersRunning: z.number().nullable(),
  containersTotal: z.number().nullable(),
  firingAlerts: z.number().nullable(),
})
export type HostSummary = z.infer<typeof HostSummary>

export const AddHostInput = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,30}$/, 'use letras minúsculas, números e hífen'),
  /** https://<ip-do-tailscale>:9443 do outro servidor. */
  url: z.string().url().max(300),
  code: z.string().min(4).max(64),
})

/** Versão do Capataz (aparece no painel e no pareamento). */
export const CAPATAZ_VERSION = '0.7.0'

/** Versão do protocolo entre painel e nó: o painel aceita nós com o mesmo número. */
export const NODE_PROTOCOL = 1

// --- Confirmações -------------------------------------------------------------------

export const ConfirmationRequest = z.object({
  id: z.string(),
  operation: z.string(),
  title: z.string(),
  target: z.string().nullable(),
  /** O que vai acontecer, em linhas curtas (estruturado pelo core, nunca texto de LLM). */
  summary: z.array(z.string()),
  /** O usuário precisa digitar exatamente isto para aprovar. */
  typeToConfirm: z.string(),
  /** Só Admin aprova. */
  adminOnly: z.boolean().default(false),
  expiresAt: z.number(),
})
export type ConfirmationRequest = z.infer<typeof ConfirmationRequest>

/** Resposta 202 de POST /api/ops/:name quando a operação precisa de confirmação. */
export const ConfirmationRequired = z.object({
  status: z.literal('confirmation_required'),
  confirmation: ConfirmationRequest,
})
export type ConfirmationRequired = z.infer<typeof ConfirmationRequired>

export const ApproveConfirmationInput = z.object({ typed: z.string().max(200) })

// --- Catálogo de operações --------------------------------------------------------

const ContainerRef = z.object({ ref: z.string().min(1).max(128) })
/** Caminho absoluto dentro do container (sem "..", sem NUL). */
const ContainerPath = z
  .string()
  .max(4096)
  .refine((p) => p.startsWith('/') && !p.includes('\0') && !p.split('/').includes('..'), 'caminho absoluto, sem ".."')
export const ContainerFsEntry = z.object({
  name: z.string(),
  type: z.enum(['file', 'dir', 'link', 'other']),
  size: z.number(),
  mtime: z.number(),
  mode: z.string(),
  owner: z.string(),
})
export type ContainerFsEntry = z.infer<typeof ContainerFsEntry>
const Ok = z.object({ ok: z.literal(true) })

export const OPS = {
  'host.info': {
    risk: 'read',
    permission: 'system.read',
    title: 'Informações do servidor',
    input: z.object({}),
    output: HostInfo,
  },
  'containers.list': {
    risk: 'read',
    permission: 'containers.read',
    title: 'Listar containers',
    input: z.object({ all: z.boolean().default(true) }),
    output: z.array(ContainerSummary),
  },
  'container.inspect': {
    risk: 'read',
    permission: 'containers.read',
    title: 'Detalhes do container',
    input: ContainerRef,
    output: ContainerDetail,
  },
  'container.stats': {
    risk: 'read',
    permission: 'containers.read',
    title: 'Uso de recursos do container',
    input: ContainerRef,
    output: ContainerStats,
  },
  'container.logs': {
    risk: 'read',
    permission: 'logs.read',
    title: 'Logs do container',
    input: ContainerRef.extend({ tail: z.number().int().min(1).max(5000).default(200) }),
    output: z.object({ text: z.string() }),
  },
  'container.start': {
    risk: 'change',
    permission: 'containers.control',
    title: 'Iniciar container',
    input: ContainerRef,
    output: Ok,
  },
  'container.stop': {
    risk: 'change',
    permission: 'containers.control',
    title: 'Parar container',
    input: ContainerRef,
    output: Ok,
  },
  'container.restart': {
    risk: 'change',
    permission: 'containers.control',
    title: 'Reiniciar container',
    input: ContainerRef,
    output: Ok,
  },
  'images.list': {
    risk: 'read',
    permission: 'system.read',
    title: 'Listar imagens',
    input: z.object({}),
    output: z.array(ImageSummary),
  },
  'volumes.list': {
    risk: 'read',
    permission: 'system.read',
    title: 'Listar volumes',
    input: z.object({}),
    output: z.array(VolumeSummary),
  },
  'networks.list': {
    risk: 'read',
    permission: 'system.read',
    title: 'Listar redes',
    input: z.object({}),
    output: z.array(NetworkSummary),
  },

  // --- Fase 2: stacks em git ---
  'stacks.list': {
    risk: 'read',
    permission: 'stacks.read',
    title: 'Listar stacks',
    input: z.object({}),
    output: z.array(StackSummary),
  },
  'stack.read': {
    risk: 'read',
    permission: 'stacks.read',
    title: 'Ver stack',
    input: z.object({ name: StackName }),
    output: StackDetail,
  },
  'stack.check': {
    risk: 'read',
    permission: 'stacks.write',
    title: 'Validar compose',
    input: z.object({ name: StackName, compose: z.string().max(200_000) }),
    output: ComposeCheck,
  },
  'stack.save': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Salvar compose',
    confirm: 'dynamic',
    input: z.object({
      name: StackName,
      compose: z.string().max(200_000),
      message: z.string().max(200).optional(),
      apply: z.boolean().default(true),
    }),
    output: StackChangeResult,
  },
  'stack.up': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Aplicar stack (up -d)',
    input: z.object({ name: StackName }),
    output: StackChangeResult,
  },
  'stack.update_images': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Atualizar imagens do stack',
    confirm: 'dynamic',
    input: z.object({ name: StackName, snapshot: z.boolean().default(true) }),
    output: StackChangeResult,
  },
  'stack.set_image': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Atualizar a versão de um serviço',
    confirm: 'dynamic',
    input: z.object({
      /** Copia os dados do stack antes (e volta com eles se a versão nova não subir). */
      snapshot: z.boolean().default(true),
      name: StackName,
      service: z.string().min(1).max(128).regex(/^[\w.-]+$/),
      image: z.string().min(1).max(255).regex(/^[\w.\-/:@]+$/, 'imagem inválida'),
    }),
    output: StackChangeResult,
  },
  'stack.snapshot_plan': {
    risk: 'read',
    permission: 'stacks.read',
    title: 'O que entra na cópia dos dados',
    input: z.object({ name: StackName }),
    output: SnapshotPlan,
  },
  'stack.snapshots': {
    risk: 'read',
    permission: 'stacks.read',
    title: 'Cópias dos dados do stack',
    input: z.object({ name: StackName }),
    output: z.array(SnapshotInfo),
  },
  'stack.snapshot_create': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Copiar os dados do stack agora',
    input: z.object({ name: StackName }),
    output: SnapshotInfo,
  },
  'stack.snapshot_restore': {
    risk: 'destructive',
    permission: 'stacks.write',
    title: 'Restaurar os dados de uma cópia',
    confirm: 'always',
    input: z.object({ name: StackName, id: SnapshotId }),
    output: SnapshotInfo,
  },
  'stack.snapshot_delete': {
    risk: 'destructive',
    permission: 'stacks.write',
    title: 'Apagar uma cópia dos dados',
    confirm: 'always',
    input: z.object({ name: StackName, id: SnapshotId }),
    output: z.object({ ok: z.literal(true) }),
  },
  'stack.snapshot_include': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Escolher pastas extras na cópia dos dados',
    input: z.object({ name: StackName, paths: z.array(z.string().regex(/^\/[^\0]*$/).max(4096)).max(20) }),
    output: z.object({ ok: z.literal(true) }),
  },
  'stack.set_auto_update': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Atualização automática do stack',
    input: z.object({ name: StackName, mode: AutoUpdateMode }),
    output: z.object({ ok: z.literal(true) }),
  },
  'updates.auto': {
    risk: 'read',
    permission: 'stacks.read',
    title: 'Atualização automática: horário, stacks e último relatório',
    input: z.object({}),
    output: z.object({
      enabled: z.boolean(),
      hour: z.number(),
      timeZone: z.string(),
      stacks: z.array(z.object({ name: z.string(), mode: AutoUpdateMode })),
      report: AutoUpdateReport.nullable(),
    }),
  },
  'updates.auto_run': {
    risk: 'change',
    permission: 'users.manage',
    title: 'Rodar a atualização automática agora',
    input: z.object({}),
    output: AutoUpdateReport.nullable(),
  },
  'routes.list': {
    risk: 'read',
    permission: 'stacks.read',
    title: 'Endereços HTTPS dos apps',
    input: z.object({}),
    output: z.object({ enabled: z.boolean(), domain: z.string().nullable(), caUrl: z.string(), routes: z.array(AppRoute) }),
  },
  'stack.set_routes': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Endereços HTTPS de um stack',
    input: z.object({
      name: StackName,
      routes: z
        .array(z.object({ host: z.string().min(1).max(42), port: z.number().int().min(1).max(65535) }))
        .max(10),
    }),
    output: z.array(AppRoute),
  },
  'stack.rollback': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Voltar stack para uma versão',
    confirm: 'always',
    input: z.object({ name: StackName, commit: z.string().regex(/^[0-9a-f]{7,40}$/) }),
    output: StackChangeResult,
  },
  'stacks.import_candidates': {
    risk: 'read',
    permission: 'stacks.read',
    title: 'Projetos que podem virar stack',
    input: z.object({}),
    output: z.array(ImportCandidate),
  },
  'stack.import': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Importar projeto como stack',
    confirm: 'always',
    // compose: só pela CLI, quando o core não enxerga o arquivo original (ex.: fora das pastas montadas).
    input: z.object({ project: z.string().min(1).max(64), compose: z.string().max(200_000).optional() }),
    output: StackSummary,
  },

  // --- Fase 3: deploy pelo painel ---
  'apps.templates': {
    risk: 'read',
    permission: 'stacks.read',
    title: 'Modelos de apps',
    input: z.object({}),
    output: z.array(AppTemplate),
  },
  'apps.list': {
    risk: 'read',
    permission: 'stacks.read',
    title: 'Listar apps',
    input: z.object({}),
    output: z.array(AppSummary),
  },
  'app.read': {
    risk: 'read',
    permission: 'stacks.read',
    title: 'Ver app',
    input: z.object({ name: StackName }),
    output: AppDetail,
  },
  'app.preview': {
    risk: 'read',
    permission: 'stacks.write',
    title: 'Pré-visualizar app',
    input: z.object({ spec: AppSpec }),
    output: AppPreview,
  },
  'app.create': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Criar app',
    confirm: 'dynamic',
    input: z.object({ spec: AppSpec }),
    output: z.object({ deploymentId: z.string() }),
  },
  'app.deploy': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Redeploy do app',
    input: z.object({ name: StackName }),
    output: z.object({ deploymentId: z.string() }),
  },
  'app.set_auto_deploy': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Ligar ou desligar o deploy automático',
    input: z.object({ name: StackName, enabled: z.boolean() }),
    output: z.object({ ok: z.literal(true) }),
  },
  'app.update_env': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Alterar variáveis do app',
    input: z.object({ name: StackName, env: z.array(AppEnvVar).max(200) }),
    output: z.object({ deploymentId: z.string() }),
  },
  'app.remove': {
    risk: 'destructive',
    permission: 'system.write',
    title: 'Remover app',
    confirm: 'always',
    input: z.object({ name: StackName, removeData: z.boolean().default(false) }),
    output: Ok,
  },
  'app.deploy_key': {
    risk: 'change',
    permission: 'stacks.write',
    title: 'Gerar deploy key',
    input: z.object({ name: StackName }),
    output: z.object({ publicKey: z.string() }),
  },
  'deployment.log': {
    risk: 'read',
    permission: 'stacks.read',
    title: 'Log do deploy',
    input: z.object({ id: z.string().uuid(), offset: z.number().int().min(0).default(0) }),
    output: DeploymentLog,
  },

  // --- Fase 4: explorador de arquivos ---
  'files.roots': {
    risk: 'read',
    permission: 'files.read',
    title: 'Raízes de arquivos',
    input: z.object({}),
    output: z.array(FileRoot),
  },
  'files.list': {
    risk: 'read',
    permission: 'files.read',
    title: 'Listar pasta',
    input: z.object({ root: z.string(), path: RelPath.default('') }),
    output: FileListing,
  },
  'files.read': {
    risk: 'read',
    permission: 'files.read',
    title: 'Ler arquivo',
    input: z.object({ root: z.string(), path: RelPath }),
    output: FileContent,
  },
  'files.write': {
    risk: 'change',
    permission: 'files.write',
    title: 'Salvar arquivo',
    // Na raiz do servidor (só Admin): apagar sempre e mexer em pasta do sistema pedem confirmação.
    confirm: 'dynamic',
    input: z.object({ root: z.string(), path: RelPath, content: z.string().max(5_000_000), etag: z.string().optional() }),
    output: z.object({ etag: z.string() }),
  },
  'files.mkdir': {
    risk: 'change',
    permission: 'files.write',
    title: 'Criar pasta',
    confirm: 'dynamic',
    input: z.object({ root: z.string(), path: RelPath }),
    output: Ok,
  },
  'files.move': {
    risk: 'change',
    permission: 'files.write',
    title: 'Renomear/mover',
    confirm: 'dynamic',
    input: z.object({ root: z.string(), from: RelPath, to: RelPath }),
    output: Ok,
  },
  'files.copy': {
    risk: 'change',
    permission: 'files.write',
    title: 'Copiar',
    confirm: 'dynamic',
    input: z.object({ root: z.string(), from: RelPath, to: RelPath }),
    output: Ok,
  },
  'files.trash': {
    risk: 'change',
    permission: 'files.write',
    title: 'Mandar para a lixeira',
    // Na raiz do servidor (só Admin): apagar sempre e mexer em pasta do sistema pedem confirmação.
    confirm: 'dynamic',
    input: z.object({ root: z.string(), paths: z.array(RelPath).min(1).max(500) }),
    output: z.object({ moved: z.number() }),
  },
  'files.trash_list': {
    risk: 'read',
    permission: 'files.read',
    title: 'Ver lixeira',
    input: z.object({ root: z.string() }),
    output: z.array(TrashItem),
  },
  'files.restore': {
    risk: 'change',
    permission: 'files.write',
    title: 'Restaurar da lixeira',
    input: z.object({ id: z.number().int() }),
    output: Ok,
  },
  'files.trash_empty': {
    risk: 'destructive',
    permission: 'system.write',
    title: 'Esvaziar lixeira',
    confirm: 'always',
    input: z.object({ root: z.string() }),
    output: z.object({ removed: z.number(), freedBytes: z.number() }),
  },

  // --- Fase 7: alertas ---
  'alerts.list': {
    risk: 'read',
    permission: 'metrics.read',
    title: 'Ver alertas',
    input: z.object({}),
    output: AlertsInfo,
  },
  'alerts.test': {
    risk: 'change',
    permission: 'users.manage',
    title: 'Enviar notificação de teste',
    input: z.object({}),
    output: z.object({ sent: z.boolean() }),
  },
  'images.check_updates': {
    risk: 'read',
    // Faz o servidor consultar registries de fora e reavaliar alertas: de Operador para cima.
    permission: 'containers.control',
    title: 'Procurar versões novas das imagens',
    input: z.object({}),
    output: ImageUpdates,
  },
  'stacks.remote_key': {
    risk: 'change',
    permission: 'users.manage',
    title: 'Gerar a chave do repositório remoto de stacks',
    input: z.object({}),
    output: z.object({ publicKey: z.string() }),
  },
  'stacks.remote_sync': {
    risk: 'change',
    permission: 'users.manage',
    title: 'Enviar o repositório de stacks para o remoto agora',
    input: z.object({}),
    output: z.object({ ok: z.boolean().nullable(), error: z.string().nullable(), sha: z.string().nullable(), at: z.number().nullable() }),
  },

  // --- Manutenção (destrutivo: Admin + confirmação) ---
  'container.fs_list': {
    risk: 'read',
    // Ler arquivos de dentro de um app é como ter o terminal: mesmo papel, e protegido fica de fora.
    permission: 'terminal.open',
    title: 'Listar arquivos dentro do container',
    input: ContainerRef.extend({ path: ContainerPath.default('/') }),
    output: z.object({ path: z.string(), entries: z.array(ContainerFsEntry) }),
  },
  'container.fs_read': {
    risk: 'read',
    permission: 'terminal.open',
    title: 'Ler arquivo dentro do container',
    input: ContainerRef.extend({ path: ContainerPath }),
    output: z.object({ path: z.string(), size: z.number(), binary: z.boolean(), truncated: z.boolean(), content: z.string().nullable() }),
  },
  'os.status': {
    risk: 'read',
    permission: 'system.read',
    title: 'Sistema operacional: versão, atualizações pendentes e reinício',
    input: z.object({ refresh: z.boolean().optional() }),
    output: OsStatus,
  },
  'os.check_updates': {
    risk: 'change',
    permission: 'system.write',
    title: 'Buscar atualizações do sistema (apt update)',
    input: z.object({}),
    output: OsStatus,
  },
  'os.upgrade': {
    risk: 'change',
    permission: 'system.write',
    title: 'Instalar as atualizações do sistema (apt upgrade)',
    confirm: 'always',
    input: z.object({}),
    output: OsJob,
  },
  'os.job_log': {
    risk: 'read',
    permission: 'system.read',
    title: 'Andamento e saída da atualização do sistema',
    input: z.object({ lines: z.number().int().min(1).max(2000).optional() }),
    output: z.object({ job: OsJob.nullable(), lines: z.array(z.string()) }),
  },
  'os.reboot': {
    risk: 'destructive',
    permission: 'system.write',
    title: 'Reiniciar o servidor',
    confirm: 'always',
    input: z.object({}),
    output: z.object({ ok: z.literal(true), at: z.number() }),
  },
  'services.list': {
    risk: 'read',
    permission: 'system.read',
    title: 'Serviços do sistema (systemd)',
    input: z.object({}),
    output: z.object({ services: z.array(SystemService) }),
  },
  'service.logs': {
    risk: 'read',
    // O journal do servidor tem logins, IPs e erros de tudo: só Admin.
    permission: 'system.write',
    title: 'Log de um serviço do sistema (journal)',
    input: z.object({ unit: ServiceUnit, lines: z.number().int().min(1).max(2000).optional() }),
    output: z.object({ unit: z.string(), lines: z.array(z.string()) }),
  },
  'service.action': {
    risk: 'change',
    permission: 'system.write',
    title: 'Iniciar, parar, reiniciar, ligar ou desligar um serviço do sistema',
    confirm: 'dynamic',
    input: z.object({ unit: ServiceUnit, action: z.enum(['start', 'stop', 'restart', 'enable', 'disable']) }),
    output: z.object({ unit: z.string(), active: z.string(), enabled: z.string().nullable() }),
  },
  'procs.list': {
    risk: 'read',
    permission: 'system.read',
    title: 'Processos do servidor: CPU e RAM agora, e de quem é cada um',
    input: z.object({}),
    output: ProcessList,
  },
  'proc.kill': {
    risk: 'destructive',
    permission: 'system.write',
    title: 'Encerrar um processo do servidor',
    confirm: 'always',
    input: z.object({ pid: z.number().int().min(2), start: z.number().int().min(0), signal: z.enum(['TERM', 'KILL']) }),
    output: z.object({ pid: z.number(), gone: z.boolean() }),
  },
  'net.status': {
    risk: 'read',
    permission: 'system.read',
    title: 'Rede do servidor: portas abertas, exposição, firewall e Tailscale',
    input: z.object({}),
    output: NetStatus,
  },
  'net.test': {
    risk: 'read',
    // Sai do servidor para a rede: só Admin.
    permission: 'system.write',
    title: 'Testar conexão a partir do servidor (ping, DNS, HTTP, porta)',
    input: NetTestInput,
    output: NetTestResult,
  },
  'diag.run': {
    risk: 'read',
    permission: 'system.read',
    title: 'Diagnóstico do servidor: o que está errado agora',
    input: z.object({}),
    output: DiagReport,
  },
  'os.cleanup': {
    risk: 'change',
    permission: 'system.write',
    title: 'Liberar espaço do sistema (journal antigo ou cache do apt)',
    confirm: 'always',
    input: z.object({ kind: z.enum(['journal', 'apt']) }),
    output: z.object({ kind: z.string(), freedBytes: z.number() }),
  },
  'timeline.list': {
    risk: 'read',
    permission: 'system.read',
    title: 'Linha do tempo de incidentes: ligou/desligou, OOM, containers, serviços, atualizações',
    input: z.object({ hours: z.number().int().min(1).max(24 * 30) }),
    output: Timeline,
  },
  'disk.report': {
    risk: 'read',
    permission: 'system.read',
    title: 'Uso de espaço: imagens, volumes, cache e pastas',
    input: z.object({}),
    output: DiskReport,
  },
  'disk.scan': {
    risk: 'read',
    // Roda um auxiliar que lê o disco todo das montagens: leve no risco, pesado no disco. Operador para cima.
    permission: 'stacks.write',
    title: 'Medir o tamanho das pastas dos apps',
    input: z.object({}),
    output: DiskReport,
  },
  'image.remove': {
    risk: 'destructive',
    permission: 'system.write',
    title: 'Remover uma imagem',
    confirm: 'always',
    input: z.object({ id: z.string().regex(/^sha256:[0-9a-f]{6,64}$/) }),
    output: z.object({ ok: z.literal(true) }),
  },
  'volume.remove': {
    risk: 'destructive',
    permission: 'system.write',
    title: 'Remover um volume sem uso',
    confirm: 'always',
    input: z.object({ name: z.string().min(1).max(255).regex(/^[\w.-]+$/) }),
    output: z.object({ ok: z.literal(true) }),
  },
  'build_cache.prune': {
    risk: 'destructive',
    permission: 'system.write',
    title: 'Limpar o cache de build',
    confirm: 'always',
    input: z.object({}),
    output: z.object({ reclaimedBytes: z.number() }),
  },
  'images.prune': {
    risk: 'destructive',
    permission: 'system.write',
    title: 'Remover imagens sem uso (dangling)',
    confirm: 'always',
    input: z.object({}),
    output: z.object({ removed: z.number(), reclaimedBytes: z.number() }),
  },
  'container.remove': {
    risk: 'destructive',
    permission: 'system.write',
    title: 'Remover container parado',
    confirm: 'always',
    input: ContainerRef,
    output: Ok,
  },
} as const satisfies Record<
  string,
  {
    risk: Risk
    permission: Permission
    title: string
    /** always: sempre pede confirmação; dynamic: o core decide pela entrada (ex.: compose perigoso). */
    confirm?: 'always' | 'dynamic'
    input: z.ZodType
    output: z.ZodType
  }
>

export type OpName = keyof typeof OPS
export type OpInput<N extends OpName> = z.input<(typeof OPS)[N]['input']>
/** Entrada já validada pelo core (padrões preenchidos). */
export type OpParsed<N extends OpName> = z.output<(typeof OPS)[N]['input']>
export type OpOutput<N extends OpName> = z.infer<(typeof OPS)[N]['output']>
export const OP_NAMES = Object.keys(OPS) as OpName[]

// --- Erros da API ----------------------------------------------------------------

export const ERROR_CODES = [
  'unauthorized',
  'forbidden',
  'not_found',
  'invalid_input',
  'rate_limited',
  'conflict',
  'csrf',
  'internal',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]
export const ApiError = z.object({ error: z.string(), code: z.enum(ERROR_CODES) })
export type ApiError = z.infer<typeof ApiError>

/** Cabeçalho obrigatório em toda requisição que não é GET (defesa contra CSRF). */
export const CSRF_HEADER = 'x-capataz-request'
