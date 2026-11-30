// Atualizações: imagens com versão nova no servidor selecionado, e o botão para atualizar com rede de proteção
// (o core anota a versão atual, baixa, aplica, espera ficar saudável e volta sozinho se não ficar).
import { useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { AutoUpdateMode, AutoUpdateReport, ImageUpdate, OpOutput } from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { callOp, errorMessage, isCancelled } from '../lib/api'
import { formatDateTime, relativeTime, toMs } from '../lib/format'
import { opKey, SNAPSHOT_READS, STACK_READS, useOp, useOpMutation } from '../lib/queries'
import { ConfirmDialog, Dialog } from '../components/Dialog'
import { useToast } from '../components/Toast'
import { shortHash } from '../components/stack'
import { Empty, ErrorBox, PageHeader, Spinner } from '../components/ui'
import { useAlerts } from './AlertsPage'
import { SnapshotOption, useSnapshotChoice } from './stacks/DataTab'

/** Separa `repo[:tag][@digest]`. A tag é o que vem depois do último ':' que fica depois da última '/' (o host do registry pode ter porta). */
export function splitImage(image: string): { repo: string; tag: string } {
  const at = image.indexOf('@')
  const ref = at >= 0 ? image.slice(0, at) : image
  const slash = ref.lastIndexOf('/')
  const colon = ref.lastIndexOf(':')
  return colon > slash ? { repo: ref.slice(0, colon), tag: ref.slice(colon + 1) } : { repo: ref, tag: 'latest' }
}

/** A mesma imagem, com outra tag: jellyfin/jellyfin:10.10.7 + 10.11.2 → jellyfin/jellyfin:10.11.2. */
export function withTag(image: string, tag: string): string {
  return `${splitImage(image).repo}:${tag}`
}

const keyOf = (u: ImageUpdate) => `${u.stack ?? ''}|${u.service ?? ''}|${u.image}|${u.containers.join(',')}`
const historyLink = (stack: string) => `/stacks/${encodeURIComponent(stack)}?tab=history`

interface Done {
  id: number
  stack: string
  text: string
  commit: string | null
  /** Quando terminou: a linha some até chegar uma verificação feita depois disso. */
  at: number
  keys: string[]
}

export function UpdatesPage() {
  const { can } = useAuth()
  const canWrite = can('stacks.write')
  const qc = useQueryClient()
  const toast = useToast()
  const q = useAlerts()
  const check = useOpMutation('images.check_updates', {
    success: (out) =>
      out.updates.length ? `${out.updates.length} imagem(ns) com versão nova.` : 'Todas as imagens estão em dia.',
    invalidate: ['alerts.list'],
  })

  // Uma atualização por stack de cada vez; stacks diferentes podem rodar juntos.
  const [running, setRunning] = useState<Record<string, string>>({}) // stack → chave da linha que disparou
  const runningRef = useRef(new Set<string>())
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [snapshotFor, setSnapshotFor] = useState<Record<string, boolean>>({})
  const [done, setDone] = useState<Done[]>([])
  const [asking, setAsking] = useState<Asking | null>(null)
  const seq = useRef(0)

  const header = (
    <PageHeader
      title="Atualizações"
      subtitle="Imagens com versão nova neste servidor. O Zelador confere os registries a cada 6 h; atualizar pelo painel guarda a versão atual e volta sozinho se a nova não subir."
      actions={
        can('containers.control') && (
          <button className="btn" disabled={check.isPending} onClick={() => check.mutate({})}>
            {check.isPending ? 'Verificando…' : 'Verificar agora'}
          </button>
        )
      }
    />
  )
  if (q.isPending)
    return (
      <>
        {header}
        <Spinner />
      </>
    )
  if (q.isError)
    return (
      <>
        {header}
        <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      </>
    )

  const info = q.data.imageUpdates
  const checkedAt = toMs(info?.checkedAt) ?? 0
  const hidden = new Set(done.filter((d) => checkedAt < d.at).flatMap((d) => d.keys))
  const all = info?.updates ?? []
  const list = all
    .filter((u) => !hidden.has(keyOf(u)))
    .sort(
      (a, b) =>
        Number(!a.stack) - Number(!b.stack) ||
        (a.stack ?? '').localeCompare(b.stack ?? '') ||
        a.image.localeCompare(b.image),
    )
  const regErrors = info?.errors ?? []

  /** `tag`: versão a fixar (null = build nova da mesma tag). */
  const run = async (u: ImageUpdate, tag: string | null, snapshot: boolean) => {
    const stack = u.stack
    if (!stack || runningRef.current.has(stack)) return
    runningRef.current.add(stack)
    const key = keyOf(u)
    setRunning((r) => ({ ...r, [stack]: key }))
    setErrors(({ [key]: _, ...rest }) => rest)
    try {
      const pin = tag && u.service
      const out = pin
        ? await callOp('stack.set_image', { name: stack, service: u.service!, image: withTag(u.image, tag), snapshot })
        : await callOp('stack.update_images', { name: stack, snapshot })
      const what = u.service ? `${u.service} de ${stack}` : stack
      const copied = snapshot ? ' Dados copiados antes.' : ''
      const text = pin
        ? `${what} atualizado: ${u.image} → ${tag}.`
        : `Imagens de ${stack} atualizadas (build nova da mesma tag).`
      // update_images baixa o stack inteiro: as outras linhas "build nova" do mesmo stack também ficam resolvidas.
      const keys = pin
        ? [key]
        : all
            .filter((x) => x.stack === stack && x.digest && !x.newTag)
            .map(keyOf)
            .concat(key)
      setDone((ds) =>
        [{ id: ++seq.current, stack, text, commit: out.commit?.hash ?? null, at: Date.now(), keys }, ...ds].slice(
          0,
          10,
        ),
      )
      toast.push({
        kind: 'ok',
        text: (pin ? `${what} atualizado para ${tag}.` : `Imagens de ${stack} atualizadas.`) + copied,
      })
    } catch (err) {
      if (!isCancelled(err)) setErrors((e) => ({ ...e, [key]: errorMessage(err) }))
    } finally {
      runningRef.current.delete(stack)
      setRunning(({ [stack]: _, ...rest }) => rest)
      for (const op of ['alerts.list', 'images.list', 'disk.report', ...SNAPSHOT_READS, ...STACK_READS])
        void qc.invalidateQueries({ queryKey: ['op', op] })
    }
  }

  return (
    <>
      {header}
      <div className="text-muted mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span title={info?.checkedAt ? formatDateTime(info.checkedAt) : undefined}>
          {info?.checkedAt ? `Última verificação ${relativeTime(info.checkedAt)}.` : 'Ainda não verificado.'}
        </span>
        <Link to="/apps" className="hover:text-fg underline-offset-2 hover:underline">
          Stacks
        </Link>
      </div>

      {regErrors.length > 0 && (
        <details className="card bg-warn-soft mb-3 px-3 py-2 text-xs">
          <summary className="text-warn cursor-pointer font-medium">
            {regErrors.length === 1
              ? '1 imagem não pôde ser conferida'
              : `${regErrors.length} imagens não puderam ser conferidas`}{' '}
            (registry fora do ar, privado ou com limite de consultas)
          </summary>
          <ul className="mt-2 flex list-disc flex-col gap-0.5 pl-5 font-mono break-all">
            {regErrors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </details>
      )}

      {done.length > 0 && (
        <section aria-labelledby="updates-done" className="mb-4">
          <h2 id="updates-done" className="text-muted mb-2 text-xs font-semibold ">
            Feito agora
          </h2>
          <ul className="flex flex-col gap-2">
            {done.map((d) => (
              <li
                key={d.id}
                className="card border-l-ok flex flex-wrap items-center gap-x-3 gap-y-1 border-l-4 p-3 text-sm"
                role="status"
              >
                <span className="bg-ok inline-block h-2 w-2 shrink-0 rounded-full" aria-hidden />
                <span className="min-w-0 flex-1 break-words">
                  {d.text}
                  {d.commit && <span className="text-muted ml-1 font-mono text-xs">{shortHash(d.commit)}</span>}
                </span>
                <Link
                  to={historyLink(d.stack)}
                  className="btn btn-sm"
                  title="Se algo não ficou bom, volte para a versão anterior pelo histórico do stack"
                >
                  Histórico (Voltar)
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {list.length === 0 ? (
        <div className="card bg-ok-soft text-ok flex items-center gap-2 p-3 text-sm">
          <span className="bg-ok inline-block h-2 w-2 rounded-full" aria-hidden />
          {info?.checkedAt
            ? 'Tudo em dia: nenhuma imagem com versão nova.'
            : can('containers.control')
              ? 'Nenhuma verificação ainda. Clique em “Verificar agora”.'
              : 'Nenhuma verificação ainda. Um Operador ou Admin pode verificar agora.'}
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.map((u) => {
            const key = keyOf(u)
            return (
              <UpdateRow
                key={key}
                u={u}
                canWrite={canWrite}
                running={!!u.stack && running[u.stack] === key}
                snapshotting={!!u.stack && running[u.stack] === key && snapshotFor[key] === true}
                blocked={!!u.stack && running[u.stack] !== undefined}
                error={errors[key] ?? null}
                onDismissError={() => setErrors(({ [key]: _, ...rest }) => rest)}
                onUpdate={(tag) => setAsking({ u, tag })}
              />
            )
          })}
        </ul>
      )}

      {can('stacks.read') && <AutoUpdateSection />}

      {asking && (
        <UpdateConfirm
          key={`${keyOf(asking.u)}|${asking.tag}`}
          asking={asking}
          onClose={() => setAsking(null)}
          onConfirm={(snapshot) => {
            const a = asking
            setAsking(null)
            setSnapshotFor((m) => ({ ...m, [keyOf(a.u)]: snapshot }))
            void run(a.u, a.tag, snapshot)
          }}
        />
      )}
    </>
  )
}

interface Asking {
  u: ImageUpdate
  /** Versão escolhida (a menor segura ou a maior); null = build nova da mesma tag. */
  tag: string | null
}

/** A versão escolhida muda o primeiro número? */
const isMajorChoice = (u: ImageUpdate, tag: string | null) => !!tag && u.major && tag === u.newTag

function confirmTitle({ u, tag }: Asking): string {
  if (tag) return `Atualizar ${u.service ?? u.stack} para ${tag}`
  return `Atualizar as imagens de ${u.stack}`
}

function UpdateConfirm({
  asking,
  onClose,
  onConfirm,
}: {
  asking: Asking
  onClose: () => void
  onConfirm: (snapshot: boolean) => void
}) {
  const choice = useSnapshotChoice(asking.u.stack)
  return (
    <Dialog
      open
      size="lg"
      title={confirmTitle(asking)}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn btn-primary" data-autofocus onClick={() => onConfirm(choice.snapshot)}>
            Atualizar agora
          </button>
        </>
      }
    >
      <div className="text-sm">
        <ConfirmText asking={asking} snapshot={choice.snapshot} option={<SnapshotOption choice={choice} />} />
      </div>
    </Dialog>
  )
}

function MajorWarning({ u, tag }: { u: ImageUpdate; tag?: string | null }) {
  const from = splitImage(u.image).tag.split('.')[0]
  const to = (tag ?? u.newTag)?.split('.')[0]
  return (
    <div className="bg-warn-soft text-warn rounded-md px-2.5 py-1.5 text-xs font-medium">
      Versão maior{from && to ? ` (${from} → ${to})` : ''} — leia as notas da versão antes: pode mudar configuração ou
      migrar o banco de dados.
    </div>
  )
}

function ConfirmText({
  asking: { u, tag },
  snapshot,
  option,
}: {
  asking: Asking
  snapshot: boolean
  option: ReactNode
}) {
  const pin = !!tag
  const target = pin ? withTag(u.image, tag) : u.image
  return (
    <div className="flex flex-col gap-3">
      {isMajorChoice(u, tag) && <MajorWarning u={u} tag={tag} />}
      {option}
      <ol className="flex list-decimal flex-col gap-1 pl-5">
        <li>Anota a versão atual (compose e imagens) para poder voltar.</li>
        {snapshot && <li>Para o app, copia os dados e sobe de novo.</li>}
        <li>
          Baixa <span className="font-mono break-all">{pin ? target : `as imagens do stack ${u.stack}`}</span>. Se o
          download falhar, nada muda.
        </li>
        <li>
          {pin
            ? 'Grava a versão nova no compose (vira um commit no histórico do stack) e aplica com up -d.'
            : 'Recria os containers do stack que mudaram (up -d). Isso vale para todas as imagens do stack, não só esta.'}
        </li>
        <li>Espera até 90 s os containers ficarem rodando e saudáveis.</li>
        <li>
          Se não ficarem, volta sozinho para a versão anterior{snapshot ? ', com os dados de antes da atualização' : ''}
          .
        </li>
      </ol>
      <div className="bg-info-soft text-info rounded-md px-2.5 py-1.5 text-xs">
        {snapshot
          ? 'Se a versão nova migrar o banco de dados e não subir, a cópia desfaz a migração. O backup completo (Backrest) continua rodando às 03:00.'
          : 'App com banco de dados (Postgres, MariaDB, SQLite…)? Sem a cópia, voltar a imagem não desfaz uma migração do banco. O Backrest copia tudo às 03:00; se a última cópia já é antiga, rode uma agora.'}
      </div>
      <p className="text-muted text-xs">Pode levar alguns minutos, dependendo do tamanho da imagem.</p>
    </div>
  )
}

function InlineSpinner() {
  return (
    <span
      className="border-line border-t-accent inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2"
      aria-hidden
    />
  )
}

interface RowProps {
  u: ImageUpdate
  canWrite: boolean
  running: boolean
  snapshotting: boolean
  blocked: boolean
  error: string | null
  onDismissError: () => void
  onUpdate: (tag: string | null) => void
}

function UpdateRow({ u, canWrite, running, snapshotting, blocked, error, onDismissError, onUpdate }: RowProps) {
  const { repo, tag } = splitImage(u.image)
  // Versão maior com uma menor segura disponível: as duas opções, a segura primeiro.
  const safe = u.major && u.minorTag && u.minorTag !== u.newTag ? u.minorTag : null
  const label = u.newTag ? `Atualizar para ${u.newTag}${safe ? ' (versão maior)' : ''}` : 'Atualizar'
  const canRun = u.stack && canWrite && (u.newTag ? !!u.service : u.digest)
  const busyTitle = blocked && !running ? 'Já há uma atualização rodando neste stack' : undefined
  return (
    <li className={`card flex flex-col gap-2 p-3 ${u.major ? 'border-l-warn border-l-4' : ''}`} aria-busy={running}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
            {u.stack ? (
              <>
                <Link to={`/stacks/${encodeURIComponent(u.stack)}`} className="font-mono font-semibold hover:underline">
                  {u.stack}
                </Link>
                {u.service && (
                  <>
                    <span className="text-muted">/</span>
                    <span className="font-mono">{u.service}</span>
                  </>
                )}
              </>
            ) : (
              <span className="font-mono font-semibold break-all">{u.containers.join(', ') || u.image}</span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted font-mono break-all">{repo}</span>
            <span className="badge font-mono" title="Tag em uso">
              {tag}
            </span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            {safe && <span className="font-medium">versão {safe} disponível</span>}
            {u.newTag && (
              <span className={safe ? 'text-muted text-xs' : 'font-medium'}>
                {safe ? `e a versão maior ${u.newTag}` : `versão ${u.newTag} disponível`}
              </span>
            )}
            {u.digest && (
              <span className={u.newTag ? 'text-muted text-xs' : 'font-medium'}>build nova da mesma tag</span>
            )}
          </div>
          {u.stack && u.containers.length > 0 && (
            <div className="text-muted mt-0.5 text-xs break-all">containers: {u.containers.join(', ')}</div>
          )}
        </div>
        {canRun && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {running ? (
              <button className="btn btn-primary btn-sm" disabled>
                Atualizando…
              </button>
            ) : (
              <>
                {safe && (
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={blocked}
                    onClick={() => onUpdate(safe)}
                    title={busyTitle ?? 'Mesmo primeiro número: sem mudanças grandes'}
                  >
                    Atualizar para {safe}
                  </button>
                )}
                <button
                  className={`btn btn-sm ${safe ? '' : 'btn-primary'}`}
                  disabled={blocked}
                  onClick={() => onUpdate(u.newTag)}
                  title={busyTitle}
                >
                  {label}
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {u.major && <MajorWarning u={u} />}

      {running && (
        <div className="text-muted flex items-center gap-2 text-xs" role="status">
          <InlineSpinner />
          {snapshotting ? 'Copiando os dados, baixando' : 'Baixando'}, aplicando e esperando ficar saudável (até 90 s
          depois de subir). Pode levar alguns minutos…
        </div>
      )}

      {error && (
        <div
          className="border-err/40 bg-err-soft text-err flex flex-col gap-1.5 rounded-md border px-3 py-2 text-sm"
          role="alert"
        >
          <div className="font-semibold">A atualização não deu certo</div>
          <div className="break-words whitespace-pre-wrap">{error}</div>
          <div className="flex flex-wrap items-center gap-2">
            {u.stack && (
              <Link to={historyLink(u.stack)} className="btn btn-sm">
                Histórico do stack
              </Link>
            )}
            <button className="btn btn-ghost btn-sm" onClick={onDismissError}>
              Fechar
            </button>
          </div>
        </div>
      )}

      {!u.stack && (
        <div className="text-muted text-xs">
          Não faz parte de um stack do Zelador:{' '}
          <Link to="/apps" className="text-fg underline">
            importe como stack para atualizar pelo painel
          </Link>
          .
        </div>
      )}
    </li>
  )
}

// --- Atualização automática -------------------------------------------------------------

export const AUTO_MODE_LABELS: Record<AutoUpdateMode, string> = {
  off: 'Desligada',
  build: 'Só build nova da mesma tag',
  minor: 'Build nova e versão menor',
}

/** 2026-11-09 → 09/11/2026 */
const formatDay = (day: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : day
}

function AutoUpdateSection() {
  const { can } = useAuth()
  const qc = useQueryClient()
  const canWrite = can('stacks.write')
  const canRun = can('users.manage')
  const q = useOp('updates.auto', {}, { refetchInterval: 60_000 })
  const [confirming, setConfirming] = useState(false)
  const setMode = useOpMutation('stack.set_auto_update', {
    success: (_out, input) => `Atualização automática de ${input.name}: ${AUTO_MODE_LABELS[input.mode].toLowerCase()}.`,
    errorPrefix: (input) => input.name,
    invalidate: ['updates.auto', 'stack.read'],
    // Já mostra a escolha nova até o refetch chegar (sem o select piscar a antiga).
    onSuccess: (_out, input) =>
      qc.setQueryData<OpOutput<'updates.auto'>>(opKey('updates.auto', {}), (old) =>
        old ? { ...old, stacks: old.stacks.map((s) => (s.name === input.name ? { ...s, mode: input.mode } : s)) } : old,
      ),
  })
  const run = useOpMutation('updates.auto_run', {
    success: (out) =>
      !out
        ? 'A atualização automática já está rodando.'
        : out.skipped
          ? `Atualização automática: ${out.skipped}.`
          : out.results.length
            ? `Atualização automática terminou: ${out.results.filter((r) => r.ok).length} de ${out.results.length} ok.`
            : 'Atualização automática: nada para atualizar.',
    invalidate: ['updates.auto', 'alerts.list', 'images.list', 'disk.report', ...SNAPSHOT_READS, ...STACK_READS],
  })

  return (
    <section aria-labelledby="auto-update" className="mt-6 flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 id="auto-update" className="text-base font-semibold">
          Atualização automática
        </h2>
        {canRun && q.data?.enabled && (
          <button className="btn btn-sm" disabled={run.isPending} onClick={() => setConfirming(true)}>
            {run.isPending ? 'Rodando…' : 'Rodar agora'}
          </button>
        )}
      </div>
      {q.isPending && <Spinner />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && (
        <>
          <div className="card flex flex-col gap-1.5 p-3 text-sm">
            {q.data.enabled ? (
              <p>
                Roda uma vez por dia, a partir das{' '}
                <strong className="tabular-nums">{String(q.data.hour).padStart(2, '0')}:30</strong> (
                {q.data.timeZone.replace(/_/g, ' ')}), depois do backup das 03:00. Se o backup não estiver em dia, não
                atualiza nada.
              </p>
            ) : (
              <p className="text-warn">A atualização automática está desligada neste servidor.</p>
            )}
            <p className="text-muted text-xs">
              Cada atualização copia os dados, espera o app ficar saudável e volta sozinha (imagem e dados) se não
              ficar. “Build nova” é a mesma tag com build mais recente (latest, stable…); “versão menor” é uma versão
              nova que não muda o primeiro número (10.10 → 10.11). Versão maior nunca é automática: fica aqui na lista
              para você decidir. O resumo vai para o Telegram.
            </p>
          </div>

          {run.isPending && (
            <div className="card text-muted flex items-center gap-2 p-3 text-xs" role="status">
              <InlineSpinner />
              Conferindo os registries e atualizando os stacks ligados, um de cada vez. Pode levar vários minutos…
            </div>
          )}

          {q.data.stacks.length === 0 ? (
            <Empty>Nenhum stack neste servidor.</Empty>
          ) : (
            <ul className="card divide-line divide-y overflow-hidden" aria-label="Atualização automática por stack">
              {[...q.data.stacks]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((s) => {
                  const pending = setMode.isPending && setMode.variables?.name === s.name
                  return (
                    <li key={s.name} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 text-sm">
                      <Link
                        to={`/stacks/${encodeURIComponent(s.name)}`}
                        className="min-w-0 flex-1 font-mono font-semibold break-all hover:underline"
                      >
                        {s.name}
                      </Link>
                      <select
                        className="select h-8 w-full text-sm sm:w-64"
                        aria-label={`Atualização automática de ${s.name}`}
                        value={pending ? setMode.variables!.mode : s.mode}
                        disabled={!canWrite || pending}
                        title={canWrite ? undefined : 'Você não tem permissão para editar stacks'}
                        onChange={(e) => setMode.mutate({ name: s.name, mode: e.target.value as AutoUpdateMode })}
                      >
                        {(Object.keys(AUTO_MODE_LABELS) as AutoUpdateMode[]).map((m) => (
                          <option key={m} value={m}>
                            {AUTO_MODE_LABELS[m]}
                          </option>
                        ))}
                      </select>
                    </li>
                  )
                })}
            </ul>
          )}

          <AutoReport report={q.data.report} />
        </>
      )}

      <ConfirmDialog
        open={confirming}
        title="Rodar a atualização automática agora"
        message={
          <div className="flex flex-col gap-2">
            <p>
              Isto atualiza de verdade, agora, os stacks com atualização automática ligada, como faria de madrugada:
            </p>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              <li>só com o backup em dia;</li>
              <li>copia os dados de cada stack antes (o app para enquanto copia);</li>
              <li>espera ficar saudável e volta sozinho se não ficar.</li>
            </ul>
            <p className="text-muted text-xs">Pode levar vários minutos.</p>
          </div>
        }
        confirmLabel="Rodar agora"
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false)
          run.mutate({})
        }}
      />
    </section>
  )
}

const RESULT_ICON = (ok: boolean | null) => (ok === true ? '✅' : ok === false ? '❌' : '⏸')
const RESULT_LABEL = (ok: boolean | null) => (ok === true ? 'deu certo' : ok === false ? 'falhou' : 'ficou para você')

function AutoReport({ report }: { report: AutoUpdateReport | null }) {
  return (
    <div
      className="card flex flex-col gap-2 p-3 text-sm"
      aria-label="Último relatório da atualização automática"
      role="region"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">Último relatório</h3>
        {report && (
          <span className="text-muted text-xs" title={formatDateTime(report.at)}>
            {formatDay(report.day)} · {relativeTime(report.at)}
          </span>
        )}
      </div>
      {!report ? (
        <div className="text-muted text-xs">Ainda não rodou.</div>
      ) : report.skipped ? (
        <div className="bg-warn-soft text-warn rounded-md px-2.5 py-1.5 text-xs">Pulada: {report.skipped}.</div>
      ) : report.results.length === 0 ? (
        <div className="text-muted text-xs">Nada para atualizar nos stacks ligados.</div>
      ) : (
        <ul className="flex flex-col gap-1">
          {report.results.map((r, i) => (
            <li key={i} className="flex items-start gap-2 text-sm">
              <span aria-label={RESULT_LABEL(r.ok)} role="img">
                {RESULT_ICON(r.ok)}
              </span>
              <span className="min-w-0 break-words">
                <span className="font-mono">
                  {r.stack}
                  {r.service ? `/${r.service}` : ''}
                </span>{' '}
                {r.change}
                {r.message && <span className="text-muted">: {r.message}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
