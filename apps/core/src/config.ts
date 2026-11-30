import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export type DiskConfig = { label: string; path: string }
export type FileRootConfig = { id: string; label: string; path: string; mode: 'rw' | 'admin' | 'ro' }

export type Config = {
  port: number
  host: string
  dataDir: string
  /** `/proc` do host (no container, montado em /host/proc). */
  procPath: string
  /** Discos para métricas: cada caminho só precisa estar no filesystem a medir (pode ser uma pasta vazia). */
  disks: DiskConfig[]
  /** Gravar também o que é digitado no terminal. Desligado: senhas digitadas em prompts sem eco iriam parar no arquivo. */
  recordTerminalInput: boolean
  /** Atrás do Caddy: confiar em X-Forwarded-For/Proto. */
  trustProxy: boolean
  /** Raiz "Servidor (/)" no explorador, só para Admin (pelo auxiliar). */
  hostRoot: boolean
  /** Nome do proxy (Caddy) cujo IP pode mandar X-Forwarded-For. */
  trustedProxyHost: string
  /** Pasta do build da web; null em desenvolvimento (o Vite serve a UI). */
  webDist: string | null
  /** Raiz dos stacks (repo git com os composes). null = stacks desligados. Mesmo caminho dentro e fora do container. */
  stacksDir: string | null
  /** Binário do docker compose (standalone). Precisa ser a mesma versão do servidor. */
  composeBin: string
  /** IP do Tailscale do servidor: portas de apps com bind "tailscale" ficam só nele. */
  tailscaleIp: string | null
  /** Raízes do explorador de arquivos. */
  fileRoots: FileRootConfig[]
  /** Endereço público do painel, para links (ex.: confirmações pedidas pelo agente). */
  publicUrl: string | null
  /** Onde ler a CA raiz deste servidor (o Caddy ao lado publica), para o pareamento. */
  tlsCaUrl: string | null
  /** Fase 7: Telegram (token do bot e chats autorizados) e limites dos alertas. */
  telegram: { token: string; chatIds: string[] } | null
  alertDiskPercent: number
  alertMemoryPercent: number
  /** Pasta onde os ganchos do Backrest gravam ok/error/warning (montada só leitura). */
  backupStatusDir: string | null
  backupMaxAgeHours: number
  /** Repositório privado para onde o repo de stacks é empurrado (ex.: git@github.com:voce/stacks.git). */
  stacksRemote: string | null
  /** Retenção: auditoria e gravações do terminal, em dias. */
  auditRetentionDays: number
  /** Cópias dos dados antes de atualizar: pasta no host (montada no mesmo caminho) e limite por cópia. */
  snapshotDir: string | null
  /** Atualização automática: hora local (0–23) e fuso. */
  autoUpdateHour: number
  /** Endereços HTTPS: domínio dos apps, pasta importada pelo Caddy, container do Caddy e porta. */
  appsDomain: string | null
  caddyAppsDir: string | null
  caddyContainer: string
  appsHttpsPort: number
  timeZone: string
  snapshotMaxBytes: number
  terminalRetentionDays: number
  stacksRemoteBranch: string
}

function parseDisks(value: string | undefined, dataDir: string): DiskConfig[] {
  if (!value) return [{ label: 'Sistema', path: dataDir }]
  return value
    .split(',')
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => {
      const [label, ...rest] = pair.split('=')
      const path = rest.join('=')
      if (!label || !path) throw new Error(`CAPATAZ_DISKS inválido: "${pair}" (use Rótulo=/caminho)`)
      return { label, path }
    })
}

/** "Stacks=/srv/docker:rw,Dados=/srv/storage:rw" → raízes. Modo: rw | admin (só Admin escreve) | ro. */
export function parseFileRoots(value: string | undefined): FileRootConfig[] {
  if (!value) return []
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((item) => {
      const m = /^([^=]+)=(\/[^:]*)(?::(rw|admin|ro))?$/.exec(item)
      if (!m) throw new Error(`CAPATAZ_FILE_ROOTS inválido: "${item}" (use Rótulo=/caminho:rw)`)
      const label = m[1]!.trim()
      const id = label.normalize('NFD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase()
      return { id, label, path: resolve(m[2]!), mode: (m[3] ?? 'ro') as FileRootConfig['mode'] }
    })
}

/** O token do bot pode vir de arquivo (Docker secret) para não aparecer no `docker inspect`. */
function readTelegram(env: NodeJS.ProcessEnv): Config['telegram'] {
  let token = env.CAPATAZ_TELEGRAM_BOT_TOKEN ?? ''
  if (!token && env.CAPATAZ_TELEGRAM_BOT_TOKEN_FILE) {
    try {
      token = readFileSync(env.CAPATAZ_TELEGRAM_BOT_TOKEN_FILE, 'utf8').trim()
    } catch {
      token = ''
    }
  }
  const chatIds = (env.CAPATAZ_TELEGRAM_CHAT_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return token && chatIds.length ? { token, chatIds } : null
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = resolve(env.CAPATAZ_DATA_DIR ?? 'data')
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '127.0.0.1',
    dataDir,
    procPath: env.CAPATAZ_PROC ?? '/proc',
    disks: parseDisks(env.CAPATAZ_DISKS, dataDir),
    recordTerminalInput: env.CAPATAZ_RECORD_TERMINAL_INPUT === 'true',
    trustProxy: env.CAPATAZ_TRUST_PROXY === 'true',
    hostRoot: env.CAPATAZ_HOST_ROOT === 'true',
    trustedProxyHost: env.CAPATAZ_TRUSTED_PROXY_HOST || 'caddy',
    webDist: env.CAPATAZ_WEB_DIST ? resolve(env.CAPATAZ_WEB_DIST) : null,
    stacksDir: env.CAPATAZ_STACKS_DIR ? resolve(env.CAPATAZ_STACKS_DIR) : null,
    composeBin: env.CAPATAZ_COMPOSE_BIN ?? 'docker-compose',
    tailscaleIp: env.CAPATAZ_TAILSCALE_IP || null,
    fileRoots: parseFileRoots(env.CAPATAZ_FILE_ROOTS),
    publicUrl: env.CAPATAZ_PUBLIC_URL?.replace(/\/+$/, '') || null,
    tlsCaUrl: env.CAPATAZ_TLS_CA_URL || null,
    telegram: readTelegram(env),
    alertDiskPercent: Number(env.CAPATAZ_ALERT_DISK_PERCENT ?? 90),
    alertMemoryPercent: Number(env.CAPATAZ_ALERT_MEMORY_PERCENT ?? 92),
    backupStatusDir: env.CAPATAZ_BACKUP_STATUS_DIR || null,
    backupMaxAgeHours: Number(env.CAPATAZ_BACKUP_MAX_AGE_HOURS ?? 26),
    stacksRemote: env.CAPATAZ_STACKS_REMOTE || null,
    auditRetentionDays: Math.max(7, Number(env.CAPATAZ_AUDIT_RETENTION_DAYS ?? 365)),
    snapshotDir: env.CAPATAZ_SNAPSHOT_DIR || null,
    appsDomain: env.CAPATAZ_APPS_DOMAIN || null,
    caddyAppsDir: env.CAPATAZ_CADDY_APPS_DIR || null,
    caddyContainer: env.CAPATAZ_CADDY_CONTAINER || 'capataz-caddy-1',
    appsHttpsPort: Number(env.CAPATAZ_APPS_HTTPS_PORT ?? 443),
    autoUpdateHour: Math.min(23, Math.max(0, Number(env.CAPATAZ_AUTO_UPDATE_HOUR ?? 4))),
    timeZone: env.CAPATAZ_TIMEZONE || 'America/Sao_Paulo',
    snapshotMaxBytes: Number(env.CAPATAZ_SNAPSHOT_MAX_GB ?? 20) * 1e9,
    terminalRetentionDays: Math.max(1, Number(env.CAPATAZ_TERMINAL_RETENTION_DAYS ?? 90)),
    stacksRemoteBranch: env.CAPATAZ_STACKS_REMOTE_BRANCH || 'main',
  }
}
