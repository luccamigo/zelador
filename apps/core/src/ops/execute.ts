import type { HostFs } from '../files/host.js'
import type { OsService } from '../os/service.js'
import type { Diag } from '../bootstrap.js'
import type { RouteService } from '../routes/service.js'
import type { DiskService } from '../disk/service.js'
import type { AutoUpdater } from '../updates/auto.js'
import type { SnapshotService } from '../snapshots/service.js'
import { OPS, type ConfirmationRequired, type OpName } from '@capataz/shared'
import { recordAudit } from '../audit.js'
import { claimConfirmation, completeConfirmation, createConfirmation, failConfirmation } from '../confirmations.js'
import type { Db } from '../db.js'
import type { ContainerTarget, HostAdapter } from '../docker/host.js'
import { ApiFailure } from '../errors.js'
import { permissionsFor } from '../rbac.js'
import type { AppService } from '../apps/service.js'
import type { AlertService } from '../alerts/service.js'
import type { FileService } from '../files/service.js'
import type { StackService } from '../stacks/service.js'
import { describeConfirmation, handlers, type OpContext } from './handlers.js'
import { decide, type Actor } from './policy.js'

export type ExecDeps = {
  db: Db
  host: HostAdapter
  stacks: StackService | null
  apps: AppService | null
  files?: FileService | null
  alerts?: AlertService | null
  snapshots?: SnapshotService | null
  auto?: AutoUpdater | null
  disk?: DiskService | null
  routes?: RouteService | null
  hostFs?: HostFs | null
  os?: OsService | null
  diag?: Diag | null
  tailscaleIp?: string | null
}
const AUDITED_READS = new Set(['files.read', 'container.fs_read', 'stack.read', 'app.read'])

export type ExecOutcome = { status: 'done'; result: unknown } | ConfirmationRequired

function isOpName(name: string): name is OpName {
  return Object.hasOwn(OPS, name)
}

function errorMessage(err: unknown) {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Único caminho para executar uma operação, seja pela UI, pela CLI ou (Fase 5) pelo MCP:
 * valida a entrada → resolve o alvo → política → confirmação (se exigida) → executa → audita.
 *
 * Leituras bem-sucedidas pela UI não são auditadas: o painel faz poll a cada poucos segundos
 * e isso enterraria os eventos que importam. Mudanças, negações, erros, CLI e MCP são.
 */
export async function executeOp(
  deps: ExecDeps,
  actor: Actor,
  name: string,
  rawInput: unknown,
  opts: { confirmed?: boolean } = {},
): Promise<ExecOutcome> {
  if (!isOpName(name)) throw new ApiFailure('not_found', `operação desconhecida: ${name}`)
  const meta = OPS[name]
  const base = {
    hostId: deps.host.id,
    userId: actor.userId || null,
    username: actor.username,
    channel: actor.channel,
    operation: name,
  } as const

  const parsed = meta.input.safeParse(rawInput ?? {})
  if (!parsed.success) {
    const message = parsed.error.issues.map((i) => `${i.path.join('.') || 'entrada'}: ${i.message}`).join('; ')
    recordAudit(deps.db, { ...base, decision: 'deny', error: `entrada inválida: ${message}`, input: rawInput })
    throw new ApiFailure('invalid_input', message)
  }
  const input = parsed.data as Record<string, unknown>
  const ref = typeof input.ref === 'string' ? input.ref : null
  const label = ref ?? (typeof input.name === 'string' ? input.name : typeof input.project === 'string' ? input.project : null)

  let target: ContainerTarget | null = null
  if (ref) {
    try {
      target = await deps.host.target(ref)
    } catch (err) {
      recordAudit(deps.db, { ...base, target: ref, decision: 'error', error: errorMessage(err), input })
      throw err
    }
  }
  const targetName = target?.name ?? label

  const decision = decide(actor, deps.host.id, { name, ...meta }, target)
  if (!decision.allow) {
    recordAudit(deps.db, { ...base, target: targetName, decision: 'deny', error: decision.reason, input })
    throw new ApiFailure('forbidden', decision.reason)
  }

  const ctx: OpContext = {
    host: deps.host,
    stacks: deps.stacks,
    apps: deps.apps,
    files: deps.files ?? null,
    alerts: deps.alerts ?? null,
    snapshots: deps.snapshots ?? null,
    auto: deps.auto ?? null,
    disk: deps.disk ?? null,
    routes: deps.routes ?? null,
    hostFs: deps.hostFs ?? null,
    os: deps.os ?? null,
    diag: deps.diag ?? null,
    tailscaleIp: deps.tailscaleIp ?? null,
    actor,
    permissions: permissionsFor(actor.bindings, deps.host.id, actor.roleCap),
  }

  const confirmKind = 'confirm' in meta ? meta.confirm : undefined
  if (!opts.confirmed && (meta.risk === 'destructive' || confirmKind)) {
    const described = await describeConfirmation(ctx, name, input, target?.name ?? null)
    const required = meta.risk === 'destructive' || confirmKind === 'always' || described !== null
    if (required) {
      const d = described ?? { summary: [`${meta.title}: ${targetName ?? ''}`.trim()], typeToConfirm: targetName ?? 'confirmar' }
      const confirmation = createConfirmation(deps.db, {
        hostId: deps.host.id,
        actor,
        operation: name,
        input,
        target: targetName,
        summary: d.summary,
        typeToConfirm: d.typeToConfirm,
        adminOnly: 'adminOnly' in d ? Boolean(d.adminOnly) : false,
      })
      recordAudit(deps.db, {
        ...base,
        operation: 'confirmation.request',
        target: targetName,
        decision: 'allow',
        input: { operation: name, confirmationId: confirmation.id },
      })
      return { status: 'confirmation_required', confirmation }
    }
  }

  const startedAt = Date.now()
  // Leitura comum pela UI não vai para a auditoria; ler arquivo (do disco ou de dentro de um app) vai.
  const audit = meta.risk !== 'read' || actor.channel !== 'ui' || AUDITED_READS.has(name)
  try {
    const exec = handlers[name] as (ctx: OpContext, input: unknown) => Promise<unknown>
    const result = await exec(ctx, input)
    if (audit) {
      recordAudit(deps.db, { ...base, target: targetName, decision: 'allow', durationMs: Date.now() - startedAt, input })
    }
    return { status: 'done', result }
  } catch (err) {
    recordAudit(deps.db, {
      ...base,
      target: targetName,
      decision: 'error',
      error: errorMessage(err),
      durationMs: Date.now() - startedAt,
      input,
    })
    throw err
  }
}

/** Aprova uma confirmação pendente e executa a ação original, como quem aprovou. */
export async function approveAndExecute(deps: ExecDeps, approver: Actor, id: string, typed: string) {
  const { operation, input } = claimConfirmation(deps.db, id, approver, typed)
  recordAudit(deps.db, {
    hostId: deps.host.id,
    userId: approver.userId || null,
    username: approver.username,
    channel: approver.channel,
    operation: 'confirmation.approve',
    decision: 'allow',
    input: { operation, confirmationId: id },
  })
  try {
    const outcome = await executeOp(deps, approver, operation, input, { confirmed: true })
    if (outcome.status !== 'done') throw new Error('confirmação devolveu outra confirmação')
    completeConfirmation(deps.db, id, outcome.result)
    return outcome.result
  } catch (err) {
    failConfirmation(deps.db, id, errorMessage(err))
    throw err
  }
}
