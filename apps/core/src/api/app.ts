import { serveStatic } from '@hono/node-server/serve-static'
import { createNodeWebSocket } from '@hono/node-ws'
import {
  AddHostInput,
  ChangePasswordInput,
  ApproveConfirmationInput,
  CAPATAZ_VERSION,
  NODE_PROTOCOL,
  CreateTokenInput,
  CreateUserInput,
  CSRF_HEADER,
  LoginInput,
  ALL_HOSTS,
  OPS,
  type OpName,
  SetupInput,
  UpdateUserInput,
  type HostMetrics,
  type Me,
  type Permission,
  type RoleBinding,
} from '@capataz/shared'
import { lookup as dnsLookup } from 'node:dns/promises'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { Readable } from 'node:stream'
import { basename, dirname, extname, join, posix, relative } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { z } from 'zod'
import { listAudit, recordAudit } from '../audit.js'
import { dummyPasswordHash, verifyPassword } from '../auth/password.js'
import { LoginRateLimiter } from '../auth/rate-limit.js'
import {
  createSession,
  deleteOtherSessions,
  deleteSession,
  deleteSessionById,
  listSessions,
  resolveSession,
  SESSION_MS,
} from '../auth/sessions.js'
import {
  countUsers,
  createUser,
  deleteUser,
  findCredentials,
  getUser,
  listUsers,
  markLogin,
  updateUser,
} from '../auth/users.js'
import type { Config } from '../config.js'
import type { Db } from '../db.js'
import type { ContainerTarget, HostAdapter } from '../docker/host.js'
import { ApiFailure } from '../errors.js'
import { createToken, listTokens, revokeToken } from '../auth/tokens.js'
import { cancelConfirmation, getConfirmation, listPendingConfirmations } from '../confirmations.js'
import { handleMcp } from '../mcp/server.js'
import type { MetricsHistory } from '../metrics-history.js'
import type { SnapshotService } from '../snapshots/service.js'
import type { AutoUpdater } from '../updates/auto.js'
import type { DiskService } from '../disk/service.js'
import type { RouteService } from '../routes/service.js'
import { HOST_ROOT_ID, hostPath, isCritical, type HostFs } from '../files/host.js'
import { firstTarEntry, normalizePath, notFound } from '../containers/fs.js'
import { TASK_IMAGE } from '../snapshots/service.js'
import type { OsService } from '../os/service.js'
import type { Diag } from '../bootstrap.js'
import { approveAndExecute, executeOp } from '../ops/execute.js'
import type { AppService } from '../apps/service.js'
import type { AlertService } from '../alerts/service.js'
import type { FileService } from '../files/service.js'
import { actorHeader, type ForwardActor, type HubService } from '../nodes/hub.js'
import { redeemPairingCode, resolveNodeToken } from '../nodes/node.js'
import WebSocket from 'ws'
import type { StackService } from '../stacks/service.js'
import { decide, TERMINAL_OP, type Actor, type PolicyOp } from '../ops/policy.js'
import { effectiveRole, permissionsFor } from '../rbac.js'
import { CastRecorder } from '../terminal.js'

const COOKIE = 'capataz_session'
const SECURE_COOKIE = '__Host-capataz_session'
const isOpName = (name: string): name is OpName => Object.hasOwn(OPS, name)
const TERMINAL_IDLE_MS = 15 * 60 * 1000
/** Terminal root do servidor: poder de Admin. */
const HOST_TERMINAL_OP: PolicyOp = { name: 'host.terminal', title: 'Terminal do servidor (root)', risk: 'change', permission: 'system.write' }
const wsPermission = (kind: string | undefined): Permission => (kind === 'host-terminal' ? 'system.write' : kind === 'terminal' ? 'terminal.open' : 'logs.read')
const WS_RECHECK_MS = Number(process.env.CAPATAZ_WS_RECHECK_MS ?? 60_000)
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024
const MAX_FILE_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024
// Só tipos que o navegador mostra sem executar nada. O resto (inclusive html/svg) vira text/plain.
const PREVIEW_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  wav: 'audio/wav',
}
const STATIC_FILE = /\.(?:js|mjs|css|map|json|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|txt)$/i

export type SetupState = { code: string | null }

export type AppDeps = {
  db: Db
  host: HostAdapter
  stacks: StackService | null
  apps: AppService | null
  files?: FileService | null
  alerts?: AlertService | null
  hub?: HubService | null
  history?: MetricsHistory | null
  snapshots?: SnapshotService | null
  auto?: AutoUpdater | null
  disk?: DiskService | null
  routes?: RouteService | null
  hostFs?: HostFs | null
  os?: OsService | null
  diag?: Diag | null
  config: Config
  metrics: { snapshot(): HostMetrics }
  setup: SetupState
}

type AuthUser = { id: number; username: string; bindings: RoleBinding[] }
type Env = {
  Variables: {
    user: AuthUser | null
    sessionToken: string | null
    target: ContainerTarget | null
    /** Canal real de quem age: em /api/node/* vem do painel (ui ou mcp). */
    channel: 'ui' | 'mcp'
  }
}

function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

function clampInt(value: string | undefined, fallback: number, min: number, max: number) {
  const n = Number.parseInt(value ?? '', 10)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

export function createApp(deps: AppDeps) {
  const { db, host, config } = deps
  const app = new Hono<Env>()
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app })
  const limiter = new LoginRateLimiter()
  const wideLimiter = new LoginRateLimiter(20, 15 * 60 * 1000)
  const ipLimiter = new LoginRateLimiter(30, 15 * 60 * 1000)
  const execDeps = { db, host, stacks: deps.stacks, apps: deps.apps, files: deps.files ?? null, alerts: deps.alerts ?? null, snapshots: deps.snapshots ?? null, auto: deps.auto ?? null, disk: deps.disk ?? null, routes: deps.routes ?? null, hostFs: deps.hostFs ?? null, os: deps.os ?? null, diag: deps.diag ?? null, tailscaleIp: config.tailscaleIp }

  // --- helpers --------------------------------------------------------------------

  const remoteAddr = (c: Context<Env>) =>
    ((c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? null)?.replace(/^::ffff:/, '') ?? null
  // X-Forwarded-For só vale vindo do Caddy: um container na mesma rede falando direto com o core não forja IP.
  const proxyIps = new Set<string>()
  const refreshProxyIps = () =>
    dnsLookup(config.trustedProxyHost, { all: true }).then(
      (list) => {
        proxyIps.clear()
        for (const a of list) proxyIps.add(a.address)
      },
      () => {},
    )
  if (config.trustProxy) {
    void refreshProxyIps()
    setInterval(() => void refreshProxyIps(), 60_000).unref()
  }
  const fromProxy = (c: Context<Env>) => {
    if (!config.trustProxy) return false
    const r = remoteAddr(c)
    // Sem endereço (testes in-process) ou do Caddy.
    return r === null || proxyIps.has(r)
  }
  const clientIp = (c: Context<Env>): string | null => {
    if (fromProxy(c)) {
      const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim()
      if (forwarded) return forwarded
    }
    return remoteAddr(c)
  }

  const isHttps = (c: Context<Env>) => fromProxy(c) && c.req.header('x-forwarded-proto') === 'https'

  const requestHost = (c: Context<Env>) =>
    (config.trustProxy ? c.req.header('x-forwarded-host') : undefined) ?? c.req.header('host')

  const sameOrigin = (c: Context<Env>) => {
    const origin = c.req.header('origin')
    if (!origin) return false
    try {
      return new URL(origin).host === requestHost(c)
    } catch {
      return false
    }
  }

  // Em HTTPS o cookie tem o prefixo __Host- (o navegador só aceita do próprio painel, sem Domain): um app num
  // subdomínio (endereços HTTPS dos apps) não consegue plantar ou sobrescrever a sessão.
  const cookieName = (c: Context<Env>) => (isHttps(c) ? SECURE_COOKIE : COOKIE)
  const setSessionCookie = (c: Context<Env>, token: string) =>
    setCookie(c, cookieName(c), token, {
      httpOnly: true,
      sameSite: 'Strict',
      secure: isHttps(c),
      path: '/',
      maxAge: SESSION_MS / 1000,
    })

  const toMe = (user: AuthUser): Me => ({
    id: user.id,
    username: user.username,
    roles: user.bindings,
    permissions: permissionsFor(user.bindings, host.id),
  })

  const actorOf = (user: AuthUser, channel: Actor['channel'] = 'ui'): Actor => ({
    userId: user.id,
    username: user.username,
    bindings: user.bindings,
    channel,
  })
  const actorFrom = (c: Context<Env>) => actorOf(requireUser(c), c.get('channel') ?? 'ui')

  const requireUser = (c: Context<Env>): AuthUser => {
    const user = c.get('user')
    if (!user) throw new ApiFailure('unauthorized', 'faça login para continuar')
    return user
  }

  const requirePermission = (user: AuthUser, permission: Permission) => {
    if (!permissionsFor(user.bindings, host.id).includes(permission)) {
      throw new ApiFailure('forbidden', 'seu papel não permite esta ação')
    }
  }

  const parseBody = async <T extends z.ZodType>(c: Context<Env>, schema: T): Promise<z.infer<T>> => {
    const body = await c.req.json().catch(() => undefined)
    const parsed = schema.safeParse(body)
    if (!parsed.success) {
      throw new ApiFailure(
        'invalid_input',
        parsed.error.issues.map((i) => `${i.path.join('.') || 'entrada'}: ${i.message}`).join('; '),
      )
    }
    return parsed.data
  }

  const loadUser = (id: number): AuthUser | null => {
    const user = getUser(db, id)
    return user ? { id: user.id, username: user.username, bindings: user.roles } : null
  }

  const audit = (c: Context<Env>, operation: string, decision: 'allow' | 'deny' | 'error', extra: object = {}) => {
    const user = c.get('user')
    recordAudit(db, {
      hostId: host.id,
      userId: user?.id ?? null,
      username: user?.username ?? null,
      channel: c.get('channel') ?? 'ui',
      operation,
      decision,
      ...extra,
    })
  }

  // --- erros e cabeçalhos ---------------------------------------------------------

  app.onError((err, c) => {
    if (err instanceof ApiFailure) return c.json({ error: err.message, code: err.code }, err.status)
    console.error(err)
    return c.json({ error: 'erro interno', code: 'internal' }, 500)
  })

  app.use('*', async (c, next) => {
    await next()
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'no-referrer')
    c.header('X-Frame-Options', 'DENY')
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), usb=(), payment=()')
    // Respostas da API (inclusive com segredos para quem pode ver) não ficam no cache do navegador.
    if (c.req.path.startsWith('/api/') && !c.res.headers.get('Cache-Control')) c.header('Cache-Control', 'no-store')
    // Rotas de arquivo definem uma CSP mais dura (sandbox); não sobrescrever.
    if (!c.res.headers.get('Content-Security-Policy')) c.header(
      'Content-Security-Policy',
      // xterm.js aplica estilos inline; scripts só do próprio painel.
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    )
  })

  // CSRF: toda escrita exige o cabeçalho (um site de fora não consegue mandá-lo sem CORS)
  // e, quando o navegador informa a origem, ela precisa ser este próprio painel.
  app.use('/api/*', async (c, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      if (c.req.header(CSRF_HEADER) !== '1') throw new ApiFailure('csrf', 'requisição sem cabeçalho de proteção CSRF')
      if (c.req.header('origin') && !sameOrigin(c)) throw new ApiFailure('csrf', 'origem não permitida')
    }
    await next()
  })

  // Sessão: carrega o usuário (se houver) para /api e /ws.
  const session = async (c: Context<Env>, next: () => Promise<void>) => {
    c.set('user', null)
    c.set('sessionToken', null)
    const token = getCookie(c, cookieName(c))
    if (token) {
      const s = resolveSession(db, token)
      const user = s ? loadUser(s.userId) : null
      if (user) {
        c.set('user', user)
        c.set('sessionToken', token)
        if (s?.renewed) setSessionCookie(c, token)
      }
    }
    await next()
  }
  app.use('/api/*', session)
  app.use('/ws/*', session)

  // --- primeiro acesso ----------------------------------------------------------

  app.get('/api/setup', (c) => c.json({ needed: deps.setup.code !== null && countUsers(db) === 0 }))

  app.post('/api/setup', async (c) => {
    if (deps.setup.code === null || countUsers(db) > 0) {
      throw new ApiFailure('conflict', 'a configuração inicial já foi feita')
    }
    const input = await parseBody(c, SetupInput)
    if (!safeEqual(input.code.trim(), deps.setup.code)) {
      audit(c, 'auth.setup', 'deny', { error: 'código de configuração incorreto' })
      throw new ApiFailure('forbidden', 'código de configuração incorreto (veja o log do core)')
    }
    const user = await createUser(db, { username: input.username, password: input.password, role: 'admin' })
    deps.setup.code = null
    const authUser = loadUser(user.id)!
    c.set('user', authUser)
    setSessionCookie(c, createSession(db, user.id, clientIp(c), Date.now(), c.req.header('user-agent') ?? null))
    markLogin(db, user.id)
    audit(c, 'auth.setup', 'allow', { target: user.username })
    return c.json(toMe(authUser))
  })

  // --- autenticação ---------------------------------------------------------------

  app.post('/api/auth/login', async (c) => {
    const input = await parseBody(c, LoginInput)
    const ip = clientIp(c) ?? '?'
    const key = `${ip}|${input.username}`
    // Três limites: o par IP+usuário (5), o usuário de qualquer IP (20) e o IP com qualquer usuário (30).
    const keys = [key, `user|${input.username}`, `ip|${ip}`]
    if (limiter.isBlocked(key) || wideLimiter.isBlocked(keys[1]!) || ipLimiter.isBlocked(keys[2]!)) {
      audit(c, 'auth.login', 'deny', { target: input.username, error: 'muitas tentativas' })
      throw new ApiFailure('rate_limited', 'muitas tentativas; espere 15 minutos')
    }
    const creds = findCredentials(db, input.username)
    // Usuário inexistente também paga o custo do hash: o tempo de resposta não revela quem existe.
    const valid = await verifyPassword(input.password, creds?.passwordHash ?? (await dummyPasswordHash()))
    if (!creds || !valid) {
      limiter.fail(key)
      wideLimiter.fail(keys[1]!)
      ipLimiter.fail(keys[2]!)
      audit(c, 'auth.login', 'deny', { target: input.username, error: 'usuário ou senha incorretos' })
      throw new ApiFailure('unauthorized', 'usuário ou senha incorretos')
    }
    limiter.reset(key)
    const user = loadUser(creds.id)!
    c.set('user', user)
    setSessionCookie(c, createSession(db, user.id, clientIp(c), Date.now(), c.req.header('user-agent') ?? null))
    markLogin(db, user.id)
    audit(c, 'auth.login', 'allow', { target: user.username })
    return c.json(toMe(user))
  })

  app.post('/api/auth/logout', (c) => {
    const token = c.get('sessionToken')
    if (token) deleteSession(db, token)
    deleteCookie(c, cookieName(c), { path: '/', secure: isHttps(c) })
    return c.body(null, 204)
  })

  app.get('/api/auth/me', (c) => c.json(toMe(requireUser(c))))

  // Trocar a própria senha: confere a atual (com o mesmo limite do login), derruba as outras sessões
  // e mantém esta (sessão nova, cookie novo).
  app.post('/api/auth/password', async (c) => {
    const user = requireUser(c)
    const input = await parseBody(c, ChangePasswordInput)
    const key = `${clientIp(c) ?? '?'}|${user.username}`
    if (limiter.isBlocked(key)) throw new ApiFailure('rate_limited', 'muitas tentativas; espere 15 minutos')
    const creds = findCredentials(db, user.username)
    if (!creds || !(await verifyPassword(input.current, creds.passwordHash))) {
      limiter.fail(key)
      audit(c, 'auth.password', 'deny', { target: user.username, error: 'senha atual incorreta' })
      throw new ApiFailure('forbidden', 'a senha atual não confere')
    }
    limiter.reset(key)
    await updateUser(db, user.id, { password: input.next }) // derruba todas as sessões dele
    setSessionCookie(c, createSession(db, user.id, clientIp(c), Date.now(), c.req.header('user-agent') ?? null))
    audit(c, 'auth.password', 'allow', { target: user.username })
    return c.body(null, 204)
  })

  // Sessões abertas: as suas; com ?all=1, as de todo mundo (quem gerencia usuários).
  app.get('/api/sessions', (c) => {
    const user = requireUser(c)
    const all = c.req.query('all') === '1' && permissionsFor(user.bindings, host.id).includes('users.manage')
    return c.json(listSessions(db, { userId: all ? undefined : user.id, currentToken: c.get('sessionToken') }))
  })
  app.post('/api/sessions/others/end', (c) => {
    const user = requireUser(c)
    const token = c.get('sessionToken')
    if (!token) throw new ApiFailure('conflict', 'sem sessão de navegador')
    const ended = deleteOtherSessions(db, user.id, token)
    audit(c, 'sessions.end_others', 'allow', { target: user.username, input: { ended } })
    return c.json({ ended })
  })
  app.delete('/api/sessions/:id', (c) => {
    const user = requireUser(c)
    const admin = permissionsFor(user.bindings, host.id).includes('users.manage')
    const owner = deleteSessionById(db, c.req.param('id'), admin ? undefined : user.id)
    if (owner === null) throw new ApiFailure('not_found', 'sessão não encontrada')
    audit(c, 'sessions.end', 'allow', { target: getUser(db, owner)?.username ?? String(owner) })
    return c.body(null, 204)
  })

  // --- operações ------------------------------------------------------------------

  const opsRoute = async (c: Context<Env>) => {
    const actor = actorFrom(c)
    const body = await c.req.json().catch(() => ({}))
    const outcome = await executeOp(execDeps, actor, c.req.param('name') ?? '', body)
    // 202: nada foi feito ainda; a UI mostra a confirmação e chama /api/confirmations/:id/approve.
    return outcome.status === 'done' ? c.json(outcome.result as object) : c.json(outcome, 202)
  }
  const approveRoute = async (c: Context<Env>) => {
    const actor = actorFrom(c)
    const { typed } = await parseBody(c, ApproveConfirmationInput)
    return c.json((await approveAndExecute(execDeps, actor, c.req.param('id') ?? '', typed)) as object)
  }
  const cancelRoute = (c: Context<Env>) => {
    const id = c.req.param('id') ?? ''
    try {
      cancelConfirmation(db, id, actorFrom(c))
    } catch (err) {
      audit(c, 'confirmation.cancel', 'deny', { input: { confirmationId: id }, error: err instanceof Error ? err.message : String(err) })
      throw err
    }
    audit(c, 'confirmation.cancel', 'allow', { input: { confirmationId: id } })
    return c.body(null, 204)
  }
  app.post('/api/ops/:name', opsRoute)
  app.post('/api/confirmations/:id/approve', approveRoute)
  app.post('/api/confirmations/:id/cancel', cancelRoute)

  // Upload de código para deploy (tar.gz). Vai direto para o disco, com limite de tamanho.
  const uploadsRoute = async (c: Context<Env>) => {
    const user = requireUser(c)
    requirePermission(user, 'stacks.write')
    if (!deps.apps) throw new ApiFailure('conflict', 'deploy pelo painel desligado neste servidor')
    const declared = Number(c.req.header('content-length') ?? 0)
    if (declared > MAX_UPLOAD_BYTES) throw new ApiFailure('invalid_input', 'pacote maior que 500 MB')
    const body = c.req.raw.body
    if (!body) throw new ApiFailure('invalid_input', 'envie o tar.gz no corpo da requisição')
    const id = randomUUID()
    const path = deps.apps.uploadPath(id)
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    let size = 0
    const out = createWriteStream(path, { mode: 0o600 })
    try {
      for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength
        if (size > MAX_UPLOAD_BYTES) throw new ApiFailure('invalid_input', 'pacote maior que 500 MB')
        if (!out.write(chunk)) await once(out, 'drain')
      }
      out.end()
      await once(out, 'finish')
    } catch (err) {
      out.destroy()
      rmSync(path, { force: true })
      throw err
    }
    deps.apps.registerUpload(id, user.id, size)
    audit(c, 'upload.create', 'allow', { input: { uploadId: id, sizeBytes: size } })
    return c.json({ uploadId: id, sizeBytes: size }, 201)
  }
  app.post('/api/uploads', uploadsRoute)

  // --- arquivos (Fase 4) ------------------------------------------------------------

  const filesFor = (c: Context<Env>, perm: Permission) => {
    const user = requireUser(c)
    requirePermission(user, perm)
    if (!deps.files) throw new ApiFailure('conflict', 'explorador desligado neste servidor')
    return { user, files: deps.files }
  }

  // Preview inline. Tipos que o navegador executaria (HTML, SVG, XML, JS…) saem como texto puro.
  // --- raiz do servidor (só Admin, pelo auxiliar) -----------------------------------------
  const hostFsFor = (c: Context<Env>) => {
    const user = requireUser(c)
    if (!deps.hostFs) throw new ApiFailure('conflict', 'a raiz do servidor está desligada (CAPATAZ_HOST_ROOT)')
    if ((c.get('channel') ?? 'ui') === 'mcp') throw new ApiFailure('forbidden', 'o agente não acessa a raiz do servidor')
    requirePermission(user, 'system.write')
    return deps.hostFs
  }
  const hostRaw = async (c: Context<Env>) => {
    const fs = hostFsFor(c)
    const f = await fs.open(c.req.query('path') ?? '')
    if (f.dir) {
      f.stream.destroy()
      await f.done()
      throw new ApiFailure('invalid_input', 'só arquivos têm pré-visualização')
    }
    audit(c, 'files.read', 'allow', { target: `Servidor:${hostPath(c.req.query('path') ?? '')}`, input: { root: HOST_ROOT_ID, path: c.req.query('path') } })
    return c.body(Readable.toWeb(f.stream) as ReadableStream, 200, {
      'Content-Type': PREVIEW_TYPES[extname(f.name).slice(1).toLowerCase()] ?? 'text/plain; charset=utf-8',
      'Content-Length': String(f.size),
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'",
      'Cache-Control': 'private, no-store',
    })
  }
  const hostDownload = async (c: Context<Env>) => {
    const fs = hostFsFor(c)
    const p = hostPath(c.req.query('path') ?? '')
    const f = await fs.open(c.req.query('path') ?? '')
    audit(c, 'files.download', 'allow', { target: `Servidor:${p}`, input: { root: HOST_ROOT_ID, path: p } })
    if (f.dir) {
      f.stream.on('close', () => void f.done())
      return c.body(Readable.toWeb(f.stream) as ReadableStream, 200, {
        'Content-Type': 'application/x-tar',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}.tar`,
      })
    }
    return c.body(Readable.toWeb(f.stream) as ReadableStream, 200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(f.size),
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    })
  }
  const hostUpload = async (c: Context<Env>) => {
    const fs = hostFsFor(c)
    const declared = Number(c.req.header('content-length') ?? NaN)
    if (!Number.isFinite(declared)) throw new ApiFailure('invalid_input', 'envio sem Content-Length')
    if (declared > MAX_FILE_UPLOAD_BYTES) throw new ApiFailure('invalid_input', 'arquivo maior que 2 GB')
    const dir = c.req.query('dir') ?? ''
    const name = c.req.query('name') ?? ''
    if (!name || name.includes('/') || name === '.' || name === '..' || name.includes('\0')) throw new ApiFailure('invalid_input', `nome inválido: "${name}"`)
    const target = hostPath(`${dir}/${name}`)
    // Enviar direto para pasta do sistema não passa pela confirmação: envie para outra pasta e mova (com confirmação).
    if (isCritical(target)) throw new ApiFailure('forbidden', 'envio direto em pasta do sistema não é permitido: envie para outra pasta e mova (com confirmação)')
    const body = c.req.raw.body
    if (!body) throw new ApiFailure('invalid_input', 'envie o arquivo no corpo da requisição')
    await fs.writeStream(`${dir}/${name}`, Readable.fromWeb(body as import('node:stream/web').ReadableStream), declared, undefined, true)
    audit(c, 'files.upload', 'allow', { target: `Servidor:${target}`, input: { root: HOST_ROOT_ID, path: target, sizeBytes: declared } })
    return c.json({ path: target.slice(1) }, 201)
  }

  const fileRawRoute = async (c: Context<Env>) => {
    if (c.req.query('root') === HOST_ROOT_ID) return hostRaw(c)
    const { files } = filesFor(c, 'files.read')
    const { abs, stat: s } = await files.openForRead(c.req.query('root') ?? '', c.req.query('path') ?? '')
    if (!s.isFile()) throw new ApiFailure('invalid_input', 'só arquivos têm pré-visualização')
    const type = PREVIEW_TYPES[extname(abs).slice(1).toLowerCase()] ?? 'text/plain; charset=utf-8'
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('range') ?? '')
    let start = 0
    let end = s.size - 1
    if (range && s.size > 0) {
      start = range[1] ? Number(range[1]) : Math.max(0, s.size - Number(range[2]))
      end = range[1] && range[2] ? Math.min(Number(range[2]), s.size - 1) : s.size - 1
      if (start > end || start >= s.size) return c.body(null, 416, { 'Content-Range': `bytes */${s.size}` })
    }
    const headers: Record<string, string> = {
      'Content-Type': type,
      'Content-Length': String(Math.max(0, end - start + 1)),
      'Accept-Ranges': 'bytes',
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(basename(abs))}`,
      'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'",
      'Cache-Control': 'private, no-store',
    }
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${s.size}`
    const stream = s.size === 0 ? Readable.from([]) : createReadStream(abs, { start, end })
    return c.body(Readable.toWeb(stream) as ReadableStream, range ? 206 : 200, headers)
  }
  app.get('/api/files/raw', fileRawRoute)

  const fileDownloadRoute = async (c: Context<Env>) => {
    if (c.req.query('root') === HOST_ROOT_ID) return hostDownload(c)
    const { files } = filesFor(c, 'files.read')
    const root = c.req.query('root') ?? ''
    const t = await files.openForRead(root, c.req.query('path') ?? '')
    audit(c, 'files.download', 'allow', { target: `${files.rootLabel(root)}:/${t.rel}`, input: { root, path: t.rel } })
    const name = basename(t.abs) || 'raiz'
    // FIFO ou dispositivo (plantado por um container) travaria uma thread ou nunca acabaria: só arquivo e pasta.
    if (!t.stat.isDirectory() && !t.stat.isFile()) throw new ApiFailure('invalid_input', 'só arquivos e pastas podem ser baixados')
    if (t.stat.isDirectory()) {
      const tar = spawn('tar', ['-czf', '-', '-C', dirname(t.abs), '--', basename(t.abs)], { stdio: ['ignore', 'pipe', 'ignore'] })
      return c.body(Readable.toWeb(tar.stdout) as ReadableStream, 200, {
        'Content-Type': 'application/gzip',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}.tar.gz`,
      })
    }
    return c.body(Readable.toWeb(createReadStream(t.abs)) as ReadableStream, 200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(t.stat.size),
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    })
  }
  app.get('/api/files/download', fileDownloadRoute)

  const fileUploadRoute = async (c: Context<Env>) => {
    if (c.req.query('root') === HOST_ROOT_ID) return hostUpload(c)
    const { user, files } = filesFor(c, 'files.write')
    const root = c.req.query('root') ?? ''
    const declared = Number(c.req.header('content-length') ?? NaN)
    // Sem tamanho declarado não dá para conferir o espaço livre antes: o navegador sempre manda.
    if (!Number.isFinite(declared)) throw new ApiFailure('invalid_input', 'envio sem Content-Length')
    if (declared > MAX_FILE_UPLOAD_BYTES) throw new ApiFailure('invalid_input', 'arquivo maior que 2 GB')
    const t = await files.prepareUpload(
      root,
      c.req.query('dir') ?? '',
      c.req.query('name') ?? '',
      declared,
      permissionsFor(user.bindings, host.id),
    )
    const body = c.req.raw.body
    if (!body) throw new ApiFailure('invalid_input', 'envie o arquivo no corpo da requisição')
    const tmp = `${t.abs}.capataz-upload-${randomUUID().slice(0, 8)}`
    const hash = createHash('sha256')
    let size = 0
    const out = createWriteStream(tmp, { flags: 'wx' })
    try {
      for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength
        if (size > MAX_FILE_UPLOAD_BYTES) throw new ApiFailure('invalid_input', 'arquivo maior que 2 GB')
        hash.update(chunk)
        if (!out.write(chunk)) await once(out, 'drain')
      }
      out.end()
      await once(out, 'finish')
      if (existsSync(t.abs)) throw new ApiFailure('conflict', 'outro envio criou este arquivo agora')
      renameSync(tmp, t.abs)
    } catch (err) {
      out.destroy()
      rmSync(tmp, { force: true })
      throw err
    }
    audit(c, 'files.upload', 'allow', {
      target: `${files.rootLabel(root)}:/${t.rel}`,
      input: { root, path: t.rel, sizeBytes: size, sha256: hash.digest('hex') },
    })
    return c.json({ path: t.rel }, 201)
  }
  app.post('/api/files/upload', fileUploadRoute)

  // Baixar de dentro de um container (API archive: funciona parado). Pasta sai como .tar.
  const containerDownloadRoute = async (c: Context<Env>) => {
    const actor = actorFrom(c)
    const ref = c.req.param('ref') ?? ''
    const raw = c.req.query('path') ?? ''
    if (!raw.startsWith('/') || raw.includes('\0') || raw.split('/').includes('..')) {
      throw new ApiFailure('invalid_input', 'caminho absoluto, sem ".."')
    }
    const path = normalizePath(raw)
    const target = await host.target(ref)
    const op = { name: 'container.fs_read', ...OPS['container.fs_read'] }
    const d = decide(actor, host.id, op, target)
    if (!d.allow) {
      audit(c, 'container.fs_download', 'deny', { target: target.name, error: d.reason })
      throw new ApiFailure('forbidden', d.reason)
    }
    const entry = await firstTarEntry(await host.archive(ref, path).catch(notFound(path)))
    audit(c, 'container.fs_download', 'allow', { target: target.name, input: { path } })
    const name = posix.basename(path) || 'raiz'
    if (entry.type === 'file') {
      return c.body(Readable.toWeb(entry.body) as ReadableStream, 200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(entry.size),
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      })
    }
    entry.body.resume()
    const tar = await host.archive(ref, path)
    return c.body(Readable.toWeb(tar) as ReadableStream, 200, {
      'Content-Type': 'application/x-tar',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}.tar`,
    })
  }
  app.get('/api/containers/:ref/fs/download', containerDownloadRoute)

  // Vê uma confirmação quem pediu e quem poderia aprová-la (a aprovação reexecuta com o papel de quem aprova).
  const canSeeConfirmation = (user: AuthUser, operation: string, requestedById: number | null) => {
    if (requestedById !== null && requestedById === user.id) return true
    if (!isOpName(operation)) return false
    const meta = OPS[operation]
    if (!permissionsFor(user.bindings, host.id).includes(meta.permission)) return false
    return meta.risk !== 'destructive' || effectiveRole(user.bindings, host.id) === 'admin'
  }
  const confirmationRoute = (c: Context<Env>) => {
    const user = requireUser(c)
    const conf = getConfirmation(db, c.req.param('id') ?? '')
    if (!canSeeConfirmation(user, conf.request.operation, conf.requestedById)) {
      throw new ApiFailure('not_found', 'confirmação não encontrada')
    }
    return c.json(conf)
  }
  app.get('/api/confirmations/:id', confirmationRoute)

  // --- tokens e MCP (Fase 5) ------------------------------------------------------------

  app.get('/api/tokens', (c) => {
    const user = requireUser(c)
    const all = c.req.query('all') === '1' && permissionsFor(user.bindings, host.id).includes('users.manage')
    return c.json(listTokens(db, all ? {} : { userId: user.id }))
  })

  app.post('/api/tokens', async (c) => {
    const user = requireUser(c)
    const input = await parseBody(c, CreateTokenInput)
    const created = createToken(db, user.id, host.id, input.name, input.roleCap)
    audit(c, 'tokens.create', 'allow', { target: created.name, input: { roleCap: created.roleCap, tokenId: created.id } })
    return c.json(created, 201)
  })

  app.delete('/api/tokens/:id', (c) => {
    const user = requireUser(c)
    const id = Number(c.req.param('id'))
    revokeToken(db, id, user.id, permissionsFor(user.bindings, host.id).includes('users.manage'))
    audit(c, 'tokens.revoke', 'allow', { input: { tokenId: id } })
    return c.body(null, 204)
  })

  // MCP: autenticação própria (Bearer), fora do cookie e do CSRF do painel.
  app.all('/mcp', (c) => handleMcp(c.req.raw, execDeps, config.publicUrl))

  app.get('/api/confirmations', (c) => {
    const user = requireUser(c)
    return c.json(listPendingConfirmations(db).filter((x) => canSeeConfirmation(user, x.operation, x.requestedById)))
  })

  // ?range=1h (padrão, memória, 10 s) | 24h | 7d | 30d (histórico em disco).
  const metricsRoute = (c: Context<Env>) => {
    requirePermission(requireUser(c), 'metrics.read')
    const range = c.req.query('range') ?? '1h'
    if (range === '1h') return c.json(deps.metrics.snapshot())
    if (range !== '24h' && range !== '7d' && range !== '30d') throw new ApiFailure('invalid_input', 'período: 1h, 24h, 7d ou 30d')
    if (!deps.history) return c.json({ intervalMs: 0, samples: [] })
    return c.json(deps.history.query(range))
  }
  app.get('/api/metrics/host', metricsRoute)

  // --- este servidor como nó de outro painel (Fase 6) --------------------------------------

  const nodeLimiter = new LoginRateLimiter(10, 15 * 60 * 1000)
  app.post('/api/node/pair', async (c) => {
    const key = `pair|${clientIp(c) ?? '?'}`
    if (nodeLimiter.isBlocked(key)) throw new ApiFailure('rate_limited', 'muitas tentativas de pareamento; espere 15 minutos')
    const input = await parseBody(
      c,
      z.object({ nonce: z.string().regex(/^[0-9a-f]{32,64}$/), mac: z.string().regex(/^[0-9a-f]{64}$/), hubName: z.string().min(1).max(100) }),
    )
    let token: string
    let nodeMac: string
    try {
      ;({ token, nodeMac } = redeemPairingCode(db, input.nonce, input.mac, input.hubName))
    } catch (err) {
      nodeLimiter.fail(key)
      audit(c, 'node.pair', 'deny', { target: input.hubName, error: 'código inválido' })
      throw err
    }
    audit(c, 'node.pair', 'allow', { target: input.hubName })
    const info = await host.info().catch(() => null)
    return c.json({ token, nodeMac, name: info?.hostname ?? host.id, version: CAPATAZ_VERSION, protocol: NODE_PROTOCOL })
  })

  // Painel autenticado pelo token de nó; o usuário real vem no cabeçalho x-capataz-actor.
  const nodeAuth: MiddlewareHandler<Env> = async (c, next) => {
    const token = (c.req.header('authorization') ?? '').replace(/^Bearer\s+/, '')
    const hub = token ? resolveNodeToken(db, token) : null
    if (!hub) return c.json({ error: 'token de nó inválido', code: 'unauthorized' }, 401)
    let actor: ForwardActor
    try {
      actor = JSON.parse(Buffer.from(c.req.header('x-capataz-actor') ?? '', 'base64url').toString('utf8'))
    } catch {
      return c.json({ error: 'cabeçalho x-capataz-actor inválido', code: 'invalid_input' }, 400)
    }
    const parsed = z
      .object({ username: z.string().min(1).max(64), role: z.enum(['admin', 'operator', 'viewer']), channel: z.enum(['ui', 'mcp']) })
      .safeParse(actor)
    if (!parsed.success) return c.json({ error: 'cabeçalho x-capataz-actor inválido', code: 'invalid_input' }, 400)
    c.set('user', {
      id: 0,
      username: `${parsed.data.username}@${hub.hubName}`,
      bindings: [{ hostId: ALL_HOSTS, role: parsed.data.role }],
    })
    c.set('channel', parsed.data.channel)
    await next()
  }
  app.get('/api/node/info', nodeAuth, async (c) => {
    const containers = await host.listContainers(true)
    const info = await host.info().catch(() => null)
    return c.json({
      name: info?.hostname ?? host.id,
      version: CAPATAZ_VERSION,
      protocol: NODE_PROTOCOL,
      containersRunning: containers.filter((x) => x.state === 'running').length,
      containersTotal: containers.length,
      firingAlerts: deps.alerts?.info().alerts.filter((a) => a.status === 'firing').length ?? 0,
    })
  })
  app.post('/api/node/ops/:name', nodeAuth, opsRoute)
  app.get('/api/node/confirmations/:id', nodeAuth, confirmationRoute)
  app.post('/api/node/confirmations/:id/approve', nodeAuth, approveRoute)
  app.post('/api/node/confirmations/:id/cancel', nodeAuth, cancelRoute)
  app.get('/api/node/metrics', nodeAuth, metricsRoute)
  // Arquivos e pacotes: corpo binário em stream, mesma política (o usuário vem do x-capataz-actor).
  app.post('/api/node/uploads', nodeAuth, uploadsRoute)
  app.get('/api/node/files/raw', nodeAuth, fileRawRoute)
  app.get('/api/node/files/download', nodeAuth, fileDownloadRoute)
  app.post('/api/node/files/upload', nodeAuth, fileUploadRoute)
  app.get('/api/node/containers/:ref/fs/download', nodeAuth, containerDownloadRoute)

  // --- este servidor como painel de outros (Fase 6) --------------------------------------

  const hubOf = () => {
    if (!deps.hub) throw new ApiFailure('conflict', 'vários servidores desligados neste painel')
    return deps.hub
  }
  const forwardActor = (c: Context<Env>, hostId: string, permission: Permission): ForwardActor => {
    const user = requireUser(c)
    const role = effectiveRole(user.bindings, hostId)
    if (!role || !permissionsFor(user.bindings, hostId).includes(permission)) {
      throw new ApiFailure('forbidden', 'seu papel não permite isso neste servidor')
    }
    return { username: user.username, role, channel: 'ui' }
  }
  const passthrough = (c: Context<Env>, res: { status: number; body: unknown }) =>
    res.status === 204 ? c.body(null, 204) : c.json(res.body as object, res.status as 200)

  app.get('/api/hosts', async (c) => {
    const user = requireUser(c)
    if (!deps.hub) {
      const info = await host.info().catch(() => null)
      return c.json([{ id: host.id, name: info?.hostname ?? host.id, local: true, url: null, status: 'online', version: CAPATAZ_VERSION, lastSeen: Date.now(), lastError: null, containersRunning: info?.containersRunning ?? null, containersTotal: info ? info.containersRunning + info.containersStopped : null, firingAlerts: null }])
    }
    // Cada um só vê os servidores em que tem algum papel.
    return c.json((await deps.hub.list()).filter((h) => effectiveRole(user.bindings, h.id)))
  })
  app.post('/api/hosts', async (c) => {
    requirePermission(requireUser(c), 'users.manage')
    const input = await parseBody(c, AddHostInput)
    const added = await hubOf().add(input.name, input.url, input.code)
    audit(c, 'hosts.add', 'allow', { target: input.name, input: { url: input.url } })
    return c.json(added, 201)
  })
  app.delete('/api/hosts/:id', (c) => {
    requirePermission(requireUser(c), 'users.manage')
    hubOf().remove(c.req.param('id'))
    audit(c, 'hosts.remove', 'allow', { target: c.req.param('id') })
    return c.body(null, 204)
  })
  app.post('/api/hosts/:hostId/ops/:name', async (c) => {
    const hostId = c.req.param('hostId')
    if (hostId === host.id) return opsRoute(c)
    const name = c.req.param('name')
    if (!isOpName(name)) throw new ApiFailure('not_found', `operação desconhecida: ${name}`)
    const actor = forwardActor(c, hostId, OPS[name].permission)
    const body = await c.req.json().catch(() => ({}))
    return passthrough(c, await hubOf().forward(hostId, 'POST', `/api/node/ops/${encodeURIComponent(name)}`, actor, body))
  })
  app.post('/api/hosts/:hostId/confirmations/:id/:action{approve|cancel}', async (c) => {
    const hostId = c.req.param('hostId')
    const action = c.req.param('action')
    if (hostId === host.id) return action === 'approve' ? approveRoute(c) : cancelRoute(c)
    const actor = forwardActor(c, hostId, 'containers.read')
    const body = await c.req.json().catch(() => ({}))
    const path = `/api/node/confirmations/${encodeURIComponent(c.req.param('id'))}/${action}`
    return passthrough(c, await hubOf().forward(hostId, 'POST', path, actor, body))
  })
  app.get('/api/hosts/:hostId/confirmations/:id', async (c) => {
    const hostId = c.req.param('hostId')
    if (hostId === host.id) return confirmationRoute(c)
    const actor = forwardActor(c, hostId, 'containers.read')
    return passthrough(c, await hubOf().forward(hostId, 'GET', `/api/node/confirmations/${encodeURIComponent(c.req.param('id'))}`, actor))
  })
  // Arquivos de outro servidor: o painel repassa o stream (Range, upload) sem guardar nada.
  const streamToNode = (path: string | ((c: Context<Env>) => string), perm: Permission, local: (c: Context<Env>) => Promise<Response>) => async (c: Context<Env>) => {
    const hostId = c.req.param('hostId') ?? ''
    if (hostId === host.id) return local(c)
    const actor = forwardActor(c, hostId, perm)
    const query = new URL(c.req.url).search
    const pass: Record<string, string> = {}
    for (const h of ['range', 'content-type', 'content-length']) {
      const v = c.req.header(h)
      if (v) pass[h] = v
    }
    const nodePath = typeof path === 'string' ? path : path(c)
    const res = await hubOf().stream(hostId, c.req.method, `${nodePath}${query}`, actor, pass, c.req.method === 'GET' ? null : c.req.raw.body)
    // Um nó comprometido não escolhe como o navegador trata a resposta: o tipo e a CSP são do painel.
    const headers: Record<string, string> = {
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'",
    }
    for (const h of ['content-length', 'content-range', 'accept-ranges']) {
      const v = res.headers[h]
      if (typeof v === 'string' && /^[\w\s=*/,-]+$/.test(v)) headers[h] = v
    }
    const fileName = posix.basename(c.req.query('path') ?? c.req.query('name') ?? 'arquivo') || 'arquivo'
    const ok = res.status >= 200 && res.status < 300
    if (!ok || c.req.method !== 'GET') {
      headers['Content-Type'] = 'application/json; charset=utf-8'
    } else if (nodePath.endsWith('/files/raw')) {
      headers['Content-Type'] = PREVIEW_TYPES[extname(fileName).slice(1).toLowerCase()] ?? 'text/plain; charset=utf-8'
      headers['Content-Disposition'] = `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`
    } else {
      headers['Content-Type'] = 'application/octet-stream'
      const dispo = res.headers['content-disposition']
      // Pasta vira .tar.gz / .tar no nó: só repassa o nome se for o padrão do próprio Capataz.
      const m = typeof dispo === 'string' ? /filename\*=UTF-8''([\w%.-]+)$/.exec(dispo) : null
      headers['Content-Disposition'] = `attachment; filename*=UTF-8''${m?.[1] ?? encodeURIComponent(fileName)}`
    }
    return c.body(Readable.toWeb(res.body) as ReadableStream, res.status as 200, headers)
  }
  app.get('/api/hosts/:hostId/files/raw', streamToNode('/api/node/files/raw', 'files.read', fileRawRoute))
  app.get('/api/hosts/:hostId/files/download', streamToNode('/api/node/files/download', 'files.read', fileDownloadRoute))
  app.post('/api/hosts/:hostId/files/upload', streamToNode('/api/node/files/upload', 'files.write', fileUploadRoute))
  app.post('/api/hosts/:hostId/uploads', streamToNode('/api/node/uploads', 'stacks.write', uploadsRoute))
  app.get(
    '/api/hosts/:hostId/containers/:ref/fs/download',
    streamToNode((c) => `/api/node/containers/${encodeURIComponent(c.req.param('ref') ?? '')}/fs/download`, 'terminal.open', containerDownloadRoute),
  )

  app.get('/api/hosts/:hostId/metrics', async (c) => {
    const hostId = c.req.param('hostId')
    if (hostId === host.id) return metricsRoute(c)
    const actor = forwardActor(c, hostId, 'metrics.read')
    return passthrough(c, await hubOf().forward(hostId, 'GET', `/api/node/metrics${new URL(c.req.url).search}`, actor))
  })

  // --- usuários ---------------------------------------------------------------------

  app.get('/api/users', (c) => {
    requirePermission(requireUser(c), 'users.manage')
    return c.json(listUsers(db))
  })

  app.post('/api/users', async (c) => {
    requirePermission(requireUser(c), 'users.manage')
    const input = await parseBody(c, CreateUserInput)
    const user = await createUser(db, input)
    audit(c, 'users.create', 'allow', { target: user.username, input: { role: input.role } })
    return c.json(user, 201)
  })

  app.patch('/api/users/:id', async (c) => {
    requirePermission(requireUser(c), 'users.manage')
    const id = Number(c.req.param('id'))
    const input = await parseBody(c, UpdateUserInput)
    try {
      const user = await updateUser(db, id, input)
      audit(c, 'users.update', 'allow', {
        target: user.username,
        input: { role: input.role, passwordChanged: Boolean(input.password) },
      })
      return c.json(user)
    } catch (err) {
      if (err instanceof ApiFailure) audit(c, 'users.update', 'deny', { target: String(id), error: err.message })
      throw err
    }
  })

  app.delete('/api/users/:id', (c) => {
    const actor = requireUser(c)
    requirePermission(actor, 'users.manage')
    const id = Number(c.req.param('id'))
    const target = getUser(db, id)
    try {
      deleteUser(db, id, actor.id)
    } catch (err) {
      if (err instanceof ApiFailure) audit(c, 'users.delete', 'deny', { target: target?.username, error: err.message })
      throw err
    }
    audit(c, 'users.delete', 'allow', { target: target?.username })
    return c.body(null, 204)
  })

  // --- auditoria --------------------------------------------------------------------

  app.get('/api/audit', (c) => {
    const user = requireUser(c)
    const perms = permissionsFor(user.bindings, host.id)
    const limit = clampInt(c.req.query('limit'), 50, 1, 500)
    const before = c.req.query('before') ? Number(c.req.query('before')) : undefined
    if (perms.includes('audit.read.all')) return c.json(listAudit(db, { limit, before }))
    if (perms.includes('audit.read.own')) return c.json(listAudit(db, { limit, before, userId: user.id }))
    throw new ApiFailure('forbidden', 'seu papel não permite ver a auditoria')
  })

  // --- WebSockets -------------------------------------------------------------------

  // Autoriza ANTES do upgrade: sem sessão, origem errada ou política negando, a conexão nem abre.
  const authorizeWs = (op: PolicyOp, requireRunning: boolean) => async (c: Context<Env>, next: () => Promise<void>) => {
    const user = c.get('user')
    if (!user) return c.json({ error: 'faça login para continuar', code: 'unauthorized' }, 401)
    if (!sameOrigin(c)) return c.json({ error: 'origem não permitida', code: 'csrf' }, 403)
    const ref = c.req.param('ref') ?? ''
    const target = await host.target(ref)
    const decision = decide(actorOf(user), host.id, op, target)
    if (!decision.allow || (requireRunning && !target.running)) {
      const reason = decision.allow ? `${target.name} não está rodando` : decision.reason
      audit(c, op.name, 'deny', { target: target.name, error: reason })
      return c.json({ error: reason, code: 'forbidden' }, 403)
    }
    c.set('target', target)
    await next()
  }

  type TerminalMessage = { type: 'input'; data: string } | { type: 'resize'; cols: number; rows: number }

  /** A conexão continua valendo? Sessão (ou token de nó) viva, usuário existe e a política ainda deixa. */
  const stillAllowed = async (c: Context<Env>, op: PolicyOp) => {
    let user: AuthUser | null = null
    const tok = c.get('sessionToken')
    if (tok) {
      const s = resolveSession(db, tok)
      user = s ? loadUser(s.userId) : null
    } else {
      const t = (c.req.header('authorization') ?? '').replace(/^Bearer\s+/, '')
      if (t && resolveNodeToken(db, t)) user = c.get('user')
    }
    if (!user) return false
    const target = await host.target(c.req.param('ref') ?? '').catch(() => null)
    return Boolean(target && decide(actorOf(user, c.get('channel') ?? 'ui'), host.id, op, target).allow)
  }
  /** Reconfere a cada minuto: rebaixar, apagar o usuário ou encerrar a sessão fecha o terminal e os logs abertos. */
  const watchAccess = (c: Context<Env>, op: PolicyOp, close: () => void, check: () => Promise<boolean> = () => stillAllowed(c, op)) => {
    const t = setInterval(() => {
      void check().then((ok) => ok || close())
    }, WS_RECHECK_MS)
    t.unref()
    return () => clearInterval(t)
  }

  const passWs: MiddlewareHandler<Env> = async (_c, next) => {
    await next()
  }
  const registerWs = (prefix: string, before: MiddlewareHandler<Env>) => {
  app.get(
    `${prefix}/logs/:ref`,
    before,
    authorizeWs({ name: 'container.logs', ...OPS['container.logs'] }, false),
    upgradeWebSocket((c) => {
      const ref = c.req.param('ref') ?? ''
      const tail = clampInt(c.req.query('tail'), 200, 1, 5000)
      let stop: (() => void) | undefined
      let unwatch: (() => void) | undefined
      return {
        async onOpen(_evt, ws) {
          unwatch = watchAccess(c, { name: 'container.logs', ...OPS['container.logs'] }, () => ws.close(1008, 'acesso revogado'))
          try {
            stop = await host.followLogs(ref, tail, (chunk) => ws.send(chunk))
          } catch (err) {
            ws.send(`[capataz] ${err instanceof Error ? err.message : String(err)}\n`)
            ws.close(1011, 'logs indisponíveis')
          }
        },
        onClose() {
          stop?.()
          unwatch?.()
        },
      }
    }),
  )

  app.get(
    `${prefix}/terminal/:ref`,
    before,
    authorizeWs(TERMINAL_OP, true),
    upgradeWebSocket((c) => {
      const user = c.get('user')!
      const target = c.get('target')!
      const ref = c.req.param('ref') ?? ''
      const cols = clampInt(c.req.query('cols'), 80, 20, 500)
      const rows = clampInt(c.req.query('rows'), 24, 5, 200)
      const sessionId = randomUUID()
      const openedAt = Date.now()
      let shell: Awaited<ReturnType<HostAdapter['openShell']>> | undefined
      let recorder: CastRecorder | undefined
      let idleTimer: NodeJS.Timeout | undefined
      let resetIdle = () => {}
      let unwatch: (() => void) | undefined

      return {
        async onOpen(_evt, ws) {
          unwatch = watchAccess(c, TERMINAL_OP, () => ws.close(1008, 'acesso revogado'))
          resetIdle = () => {
            clearTimeout(idleTimer)
            idleTimer = setTimeout(() => ws.close(1000, 'inatividade'), TERMINAL_IDLE_MS)
          }
          try {
            shell = await host.openShell(ref, cols, rows)
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err)
            audit(c, 'terminal.open', 'error', { target: target.name, error: reason })
            ws.send(`\r\n[capataz] ${reason}\r\n`)
            ws.close(1011, 'terminal indisponível')
            return
          }
          const dir = join(config.dataDir, 'terminal')
          recorder = new CastRecorder(dir, sessionId, cols, rows, shell.name, config.recordTerminalInput)
          db.prepare(
            'insert into terminal_sessions (id, user_id, host_id, container, started_at, transcript_path) values (?, ?, ?, ?, ?, ?)',
          ).run(sessionId, user.id, host.id, shell.name, openedAt, relative(config.dataDir, recorder.path))
          audit(c, 'terminal.open', 'allow', { target: shell.name, input: { sessionId } })
          ws.send(`\x1b[33m[capataz] sessão gravada · ${shell.name} · ${user.username}\x1b[0m\r\n`)
          resetIdle()

          // Um caractere UTF-8 pode vir partido entre pedaços; o decoder segura os bytes incompletos.
          const decoder = new StringDecoder('utf8')
          shell.stream.on('data', (chunk: Buffer) => {
            const text = decoder.write(chunk)
            if (!text) return
            recorder?.output(text)
            ws.send(text)
          })
          shell.stream.on('end', () => ws.close(1000, 'shell encerrado'))
          shell.stream.on('error', () => ws.close(1011, 'erro no stream'))
        },
        onMessage(evt) {
          if (!shell) return
          let msg: TerminalMessage
          try {
            msg = JSON.parse(String(evt.data))
          } catch {
            return
          }
          if (msg.type === 'input' && typeof msg.data === 'string') {
            shell.stream.write(msg.data)
            recorder?.input(msg.data)
            resetIdle()
          } else if (msg.type === 'resize') {
            const w = clampInt(String(msg.cols), cols, 20, 500)
            const h = clampInt(String(msg.rows), rows, 5, 200)
            shell.resize(w, h).catch(() => {})
            recorder?.resize(w, h)
          }
        },
        onClose() {
          clearTimeout(idleTimer)
          unwatch?.()
          shell?.stream.end()
          if (!shell) return
          const durationMs = Date.now() - openedAt
          db.prepare('update terminal_sessions set ended_at = ? where id = ?').run(Date.now(), sessionId)
          audit(c, 'terminal.close', 'allow', { target: shell.name, durationMs, input: { sessionId } })
        },
      }
    }),
  )
  }

  // Terminal do próprio servidor (root): só Admin, nunca o agente, gravado como o dos containers.
  const hostTerminalAllowed = async (c: Context<Env>) => {
    let user: AuthUser | null = null
    const tok = c.get('sessionToken')
    if (tok) {
      const s = resolveSession(db, tok)
      user = s ? loadUser(s.userId) : null
    } else {
      const t = (c.req.header('authorization') ?? '').replace(/^Bearer\s+/, '')
      if (t && resolveNodeToken(db, t)) user = c.get('user')
    }
    return Boolean(user && (c.get('channel') ?? 'ui') !== 'mcp' && decide(actorOf(user, c.get('channel') ?? 'ui'), host.id, HOST_TERMINAL_OP, null).allow)
  }
  const registerHostTerminal = (prefix: string, before: MiddlewareHandler<Env>) =>
    app.get(
      `${prefix}/host-terminal/:ref`,
      before,
      async (c, next) => {
        const user = c.get('user')
        if (!user) return c.json({ error: 'faça login para continuar', code: 'unauthorized' }, 401)
        if (!sameOrigin(c)) return c.json({ error: 'origem não permitida', code: 'csrf' }, 403)
        if (!config.hostRoot) return c.json({ error: 'o acesso root ao servidor está desligado (CAPATAZ_HOST_ROOT)', code: 'conflict' }, 409)
        if ((c.get('channel') ?? 'ui') === 'mcp') return c.json({ error: 'o agente não abre o terminal do servidor', code: 'forbidden' }, 403)
        const d = decide(actorOf(user, c.get('channel') ?? 'ui'), host.id, HOST_TERMINAL_OP, null)
        if (!d.allow) {
          audit(c, 'host.terminal', 'deny', { target: 'servidor', error: d.reason })
          return c.json({ error: d.reason, code: 'forbidden' }, 403)
        }
        await next()
      },
      upgradeWebSocket((c) => {
        const user = c.get('user')!
        const cols = clampInt(c.req.query('cols'), 80, 20, 500)
        const rows = clampInt(c.req.query('rows'), 24, 5, 200)
        const sessionId = randomUUID()
        const openedAt = Date.now()
        let shell: Awaited<ReturnType<HostAdapter['openHostShell']>> | undefined
        let recorder: CastRecorder | undefined
        let idleTimer: NodeJS.Timeout | undefined
        let resetIdle = () => {}
        let unwatch: (() => void) | undefined
        return {
          async onOpen(_evt, ws) {
            unwatch = watchAccess(c, HOST_TERMINAL_OP, () => ws.close(1008, 'acesso revogado'), () => hostTerminalAllowed(c))
            resetIdle = () => {
              clearTimeout(idleTimer)
              idleTimer = setTimeout(() => ws.close(1000, 'inatividade'), TERMINAL_IDLE_MS)
            }
            try {
              shell = await host.openHostShell(TASK_IMAGE, cols, rows)
            } catch (err) {
              const reason = err instanceof Error ? err.message : String(err)
              audit(c, 'host.terminal', 'error', { target: 'servidor', error: reason })
              ws.send(`\r\n[capataz] ${reason}\r\n`)
              ws.close(1011, 'terminal indisponível')
              return
            }
            recorder = new CastRecorder(join(config.dataDir, 'terminal'), sessionId, cols, rows, 'servidor', config.recordTerminalInput)
            db.prepare(
              'insert into terminal_sessions (id, user_id, host_id, container, started_at, transcript_path) values (?, ?, ?, ?, ?, ?)',
            ).run(sessionId, user.id, host.id, '(servidor)', openedAt, relative(config.dataDir, recorder.path))
            audit(c, 'host.terminal', 'allow', { target: 'servidor', input: { sessionId } })
            ws.send(`\x1b[31m[capataz] TERMINAL ROOT DO SERVIDOR · sessão gravada · ${user.username}\x1b[0m\r\n`)
            resetIdle()
            const decoder = new StringDecoder('utf8')
            shell.stream.on('data', (chunk: Buffer) => {
              const text = decoder.write(chunk)
              if (!text) return
              recorder?.output(text)
              ws.send(text)
            })
            shell.stream.on('end', () => ws.close(1000, 'shell encerrado'))
            shell.stream.on('error', () => ws.close(1011, 'erro no stream'))
          },
          onMessage(evt) {
            if (!shell) return
            let msg: TerminalMessage
            try {
              msg = JSON.parse(String(evt.data))
            } catch {
              return
            }
            if (msg.type === 'input' && typeof msg.data === 'string') {
              shell.stream.write(msg.data)
              recorder?.input(msg.data)
              resetIdle()
            } else if (msg.type === 'resize') {
              const w = clampInt(String(msg.cols), cols, 20, 500)
              const h = clampInt(String(msg.rows), rows, 5, 200)
              shell.resize(w, h).catch(() => {})
              recorder?.resize(w, h)
            }
          },
          onClose() {
            clearTimeout(idleTimer)
            unwatch?.()
            if (!shell) return
            void shell.close?.()
            db.prepare('update terminal_sessions set ended_at = ? where id = ?').run(Date.now(), sessionId)
            audit(c, 'host.terminal.close', 'allow', { target: 'servidor', durationMs: Date.now() - openedAt, input: { sessionId } })
          },
        }
      }),
    )
  registerHostTerminal('/ws', passWs)
  registerHostTerminal('/ws/node', nodeAuth)

  registerWs('/ws', passWs)
  // Nó: o painel abre o WebSocket com o token de nó e manda Origin = o próprio nó.
  registerWs('/ws/node', nodeAuth)

  // Painel → nó: encaminha logs e terminal de outro servidor, frame a frame.
  app.get('/ws/hosts/:hostId/:kind{logs|terminal|host-terminal}/:ref', async (c, next) => {
    const user = c.get('user')
    if (!user) return c.json({ error: 'faça login para continuar', code: 'unauthorized' }, 401)
    if (!sameOrigin(c)) return c.json({ error: 'origem não permitida', code: 'csrf' }, 403)
    const hostId = c.req.param('hostId')
    forwardActor(c, hostId, wsPermission(c.req.param('kind')))
    hubOf().wsTarget(hostId)
    await next()
  }, upgradeWebSocket((c) => {
    const hostId = c.req.param('hostId') ?? ''
    const kind = c.req.param('kind') ?? 'logs'
    const ref = c.req.param('ref') ?? ''
    const t = hubOf().wsTarget(hostId)
    const actor = forwardActor(c, hostId, wsPermission(kind))
    const url = new URL(t.url)
    const query = new URL(c.req.url).search
    const upstreamUrl = `${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host}/ws/node/${kind}/${encodeURIComponent(ref)}${query}`
    let upstream: WebSocket | undefined
    return {
      onOpen(_evt, ws) {
        upstream = new WebSocket(upstreamUrl, {
          maxPayload: 4 * 1024 * 1024, // frames de log/terminal são pequenos; um nó não manda 100 MB de uma vez
          headers: { authorization: `Bearer ${t.token}`, 'x-capataz-actor': actorHeader(actor), origin: `${url.protocol}//${url.host}` },
          ...(t.caPem ? { ca: t.caPem, rejectUnauthorized: true } : {}),
        })
        upstream.on('message', (data) => ws.send(String(data)))
        upstream.on('close', (code, reason) => {
          // 1005/1006 (sem frame de fechamento) não podem ser repassados: lançariam e derrubariam o painel.
          const valid = code === 1000 || (code >= 1001 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999)
          try {
            ws.close(valid ? code : code === 1005 ? 1000 : 1011, reason.toString().slice(0, 120))
          } catch {
            // já fechado
          }
        })
        upstream.on('unexpected-response', (_req, res) => { try { ws.close(1008, `recusado pelo servidor (${res.statusCode})`) } catch { /* fechado */ } })
        upstream.on('error', () => { try { ws.close(1011, 'servidor indisponível') } catch { /* fechado */ } })
      },
      onMessage(evt) {
        if (upstream?.readyState === WebSocket.OPEN) upstream.send(String(evt.data))
      },
      onClose() {
        upstream?.close()
      },
    }
  }))

  // --- UI ---------------------------------------------------------------------------

  if (config.webDist) {
    const root = config.webDist
    const indexPath = join(root, 'index.html')
    app.use('/*', serveStatic({ root }))
    // Rotas do React (ex.: /containers/jellyfin) devolvem o index.html. Arquivo estático que não existe
    // (ex.: um JS de build antigo) é 404: devolver HTML no lugar de JS deixa a tela em branco sem erro claro.
    app.get('*', (c) => {
      const path = c.req.path
      if (path.startsWith('/api/') || path.startsWith('/ws/') || path.startsWith('/assets/') || STATIC_FILE.test(path)) {
        throw new ApiFailure('not_found', 'rota não encontrada')
      }
      // Lido a cada vez (é pequeno): um build novo da UI vale sem reiniciar o core.
      return c.html(readFileSync(indexPath, 'utf8'))
    })
  }

  app.notFound((c) => c.json({ error: 'rota não encontrada', code: 'not_found' }, 404))

  return { app, injectWebSocket }
}
