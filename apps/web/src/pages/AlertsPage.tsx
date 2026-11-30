// Alertas (Fase 7): o que está disparando agora, o histórico e o Telegram, no servidor selecionado.
import { Link } from 'react-router'
import type { Alert, AlertRule, AlertsInfo } from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { useOp, useOpMutation } from '../lib/queries'
import { formatDateTime, formatDuration, relativeTime, toMs } from '../lib/format'
import { CopyButton } from '../components/CopyButton'
import { useToast } from '../components/Toast'
import { Empty, ErrorBox, PageHeader, Spinner, TableWrap } from '../components/ui'

export const RULE_LABELS: Record<AlertRule, string> = {
  container_unhealthy: 'Container com falha',
  container_restarting: 'Reiniciando em loop',
  container_died: 'Container parou sozinho',
  disk_full: 'Disco cheio',
  memory_high: 'RAM alta',
  deploy_failed: 'Deploy falhou',
  host_offline: 'Servidor offline',
  backup_failed: 'Backup falhou',
  backup_late: 'Backup atrasado',
  image_update: 'Imagem com versão nova',
  stacks_push_failed: 'Cópia dos stacks falhou',
  os_security_updates: 'Segurança do sistema pendente',
  os_reboot_required: 'Servidor pede reinício',
  os_upgrade_failed: 'Atualização do sistema falhou',
}

/** Para onde o alerta leva: o container, o app, ou a visão geral (disco/RAM). */
export function alertLink(a: Alert): { to: string; label: string } | null {
  switch (a.rule) {
    case 'container_unhealthy':
    case 'container_restarting':
    case 'container_died':
      return a.target ? { to: `/containers/${encodeURIComponent(a.target)}`, label: 'Ver container' } : null
    case 'deploy_failed':
      return a.target ? { to: `/apps/${encodeURIComponent(a.target)}`, label: 'Ver app' } : null
    case 'disk_full':
    case 'memory_high':
      return { to: '/servidor?tab=metricas', label: 'Ver métricas' }
    case 'host_offline':
      return { to: '/ajustes?tab=servidores', label: 'Ver servidores' }
    case 'image_update':
      return { to: '/servidor?tab=atualizacoes', label: 'Ver atualizações' }
    case 'os_security_updates':
    case 'os_reboot_required':
    case 'os_upgrade_failed':
      return { to: '/servidor?tab=sistema', label: 'Ver sistema' }
    case 'backup_failed':
    case 'backup_late':
    case 'stacks_push_failed':
      return null
  }
}

const SEVERITY_ORDER: Record<Alert['severity'], number> = { critical: 0, warning: 1, info: 2 }

/** Mesma chave da página: o contador da navegação reaproveita o cache. */
export function useAlerts(enabled = true) {
  return useOp('alerts.list', {}, { refetchInterval: 30_000, enabled })
}

export function AlertsPage() {
  const q = useAlerts()
  if (q.isPending)
    return (
      <>
        <PageHeader title="Alertas" />
        <Spinner />
      </>
    )
  if (q.isError)
    return (
      <>
        <PageHeader title="Alertas" />
        <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      </>
    )

  const firing = q.data.alerts
    .filter((a) => a.status === 'firing')
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.firstSeen - a.firstSeen)
  const resolved = q.data.alerts.filter((a) => a.status === 'resolved')

  return (
    <>
      <PageHeader
        title="Alertas"
        subtitle="Regras conferidas a cada 30 s: containers com problema, disco, RAM, deploys que falharam, servidores fora do ar, backup e imagens com versão nova."
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <section aria-labelledby="alerts-firing">
            <h2 id="alerts-firing" className="text-muted mb-2 text-xs font-semibold ">
              Disparando agora {firing.length > 0 && `(${firing.length})`}
            </h2>
            {firing.length === 0 ? (
              <div className="card bg-ok-soft text-ok flex items-center gap-2 p-3 text-sm">
                <span className="bg-ok inline-block h-2 w-2 rounded-full" aria-hidden />
                Tudo certo: nenhum alerta disparando.
              </div>
            ) : (
              <ul className="flex flex-col gap-2">
                {firing.map((a) => (
                  <FiringAlert key={a.key} a={a} />
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="alerts-history">
            <h2 id="alerts-history" className="text-muted mb-2 text-xs font-semibold ">
              Resolvidos
            </h2>
            {resolved.length === 0 ? (
              <Empty>Nenhum alerta resolvido ainda.</Empty>
            ) : (
              <TableWrap>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Alerta</th>
                      <th scope="col">Começou</th>
                      <th scope="col">Durou</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resolved.map((a) => {
                      const start = toMs(a.firstSeen)
                      const end = toMs(a.resolvedAt ?? a.lastSeen)
                      const link = alertLink(a)
                      return (
                        <tr key={a.key}>
                          <td>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <SeverityBadge severity={a.severity} />
                              <span className="text-muted text-xs">{RULE_LABELS[a.rule]}</span>
                            </div>
                            <div className="mt-0.5 break-words">
                              {link ? (
                                <Link to={link.to} className="hover:underline">
                                  {a.message}
                                </Link>
                              ) : (
                                a.message
                              )}
                            </div>
                          </td>
                          <td className="text-muted whitespace-nowrap" title={formatDateTime(a.firstSeen)}>
                            {relativeTime(a.firstSeen)}
                          </td>
                          <td
                            className="text-muted whitespace-nowrap"
                            title={`resolvido ${formatDateTime(a.resolvedAt)}`}
                          >
                            {start != null && end != null ? formatDuration(Math.max(0, end - start)) : '—'}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </section>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <NotificationsCard telegram={q.data.telegram} thresholds={q.data.thresholds} />
          <BackupCard backup={q.data.backup ?? null} />
          <UpdatesCard updates={q.data.imageUpdates} onDone={() => void q.refetch()} />
          <StacksRemoteCard remote={q.data.stacksRemote ?? null} onDone={() => void q.refetch()} />
        </div>
      </div>
    </>
  )
}

function SeverityBadge({ severity }: { severity: Alert['severity'] }) {
  if (severity === 'critical') return <span className="badge bg-err-soft text-err">crítico</span>
  if (severity === 'warning') return <span className="badge bg-warn-soft text-warn">atenção</span>
  return <span className="badge">info</span>
}

function FiringAlert({ a }: { a: Alert }) {
  const link = alertLink(a)
  const critical = a.severity === 'critical'
  return (
    <li
      className={`card flex flex-wrap items-center gap-3 border-l-4 p-3 ${critical ? 'border-l-err' : a.severity === 'info' ? 'border-l-line' : 'border-l-warn'}`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <SeverityBadge severity={a.severity} />
          <span className="text-muted text-xs">{RULE_LABELS[a.rule]}</span>
        </div>
        <div className="mt-1 font-medium break-words">{a.message}</div>
        <div className="text-muted mt-0.5 text-xs" title={formatDateTime(a.firstSeen)}>
          desde {relativeTime(a.firstSeen)} · visto {relativeTime(a.lastSeen)}
        </div>
      </div>
      {link && (
        <Link to={link.to} className="btn btn-sm">
          {link.label}
        </Link>
      )}
    </li>
  )
}

const ENV_EXAMPLE = `CAPATAZ_TELEGRAM_BOT_TOKEN_FILE=/data/telegram-token
CAPATAZ_TELEGRAM_CHAT_IDS=123456789`

function NotificationsCard({
  telegram,
  thresholds,
}: {
  telegram: boolean
  thresholds: { diskPercent: number; memoryPercent: number }
}) {
  const { can } = useAuth()
  const toast = useToast()
  const test = useOpMutation('alerts.test', {
    success: (out) => (out.sent ? 'Mensagem de teste enviada. Confira o Telegram.' : null),
    onSuccess: (out) => {
      if (!out.sent)
        toast.push({
          kind: 'err',
          text: 'O Telegram não confirmou o envio. Confira o token do bot e os ids dos chats.',
        })
    },
  })
  return (
    <aside className="card flex h-fit flex-col gap-3 p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Notificações</h2>
        {telegram ? (
          <span className="badge bg-ok-soft text-ok">Telegram ligado</span>
        ) : (
          <span className="badge">Telegram desligado</span>
        )}
      </div>

      {telegram ? (
        <>
          <p className="text-muted text-xs">
            Alertas novos e resolvidos vão para o Telegram (segredos são mascarados). Um alerta que continua disparando
            é lembrado a cada 6 h. Resumo semanal aos domingos.
          </p>
          {can('users.manage') && (
            <button className="btn btn-sm self-start" disabled={test.isPending} onClick={() => test.mutate({})}>
              {test.isPending ? 'Enviando…' : 'Enviar teste'}
            </button>
          )}
        </>
      ) : (
        <div className="flex flex-col gap-2 text-xs">
          <p className="text-muted">
            Os alertas aparecem aqui de qualquer jeito. Para receber no celular, crie um bot com o @BotFather, grave o
            token no arquivo /data/telegram-token do core (fica fora do .env e do git) e defina no{' '}
            <span className="font-mono">.env</span> do Zelador deste servidor:
          </p>
          <div className="flex items-start gap-2">
            <pre className="bg-code-bg text-code-fg min-w-0 flex-1 overflow-x-auto rounded-md px-2.5 py-1.5 font-mono text-[11px]">
              {ENV_EXAMPLE}
            </pre>
            <CopyButton text={ENV_EXAMPLE} />
          </div>
          <p className="text-muted">
            O id do chat aparece em <span className="font-mono">getUpdates</span> depois que você manda uma mensagem ao
            bot. Vários chats: separe por vírgula. Depois, reinicie o Zelador.
          </p>
        </div>
      )}

      <div className="border-line border-t pt-3">
        <div className="label">Limites</div>
        <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-xs">
          <dt className="text-muted">Disco</dt>
          <dd className="font-medium tabular-nums">≥ {thresholds.diskPercent}%</dd>
          <dt className="text-muted">RAM (por ~1 min)</dt>
          <dd className="font-medium tabular-nums">≥ {thresholds.memoryPercent}%</dd>
        </dl>
        <p className="text-muted mt-1.5 text-[11px]">
          Ajuste com <span className="font-mono">CAPATAZ_ALERT_DISK_PERCENT</span> e{' '}
          <span className="font-mono">CAPATAZ_ALERT_MEMORY_PERCENT</span>.
        </p>
      </div>
    </aside>
  )
}

const BACKUP_HOOKS_HELP =
  'Configure os ganchos do Backrest e CAPATAZ_BACKUP_STATUS_DIR (ver backup/RUNBOOK.md, "Situação do backup no painel").'

function BackupCard({ backup }: { backup: AlertsInfo['backup'] | null }) {
  const lastOk = backup?.lastOk ?? null
  const failed = backup && backup.lastError && backup.lastError > (lastOk ?? 0)
  const late = backup && lastOk && Date.now() - lastOk > backup.maxAgeHours * 3_600_000
  return (
    <section className="card flex flex-col gap-2 p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Backup</h2>
        {!backup ? (
          <span className="badge">sem informação</span>
        ) : failed ? (
          <span className="badge bg-err-soft text-err">falhou</span>
        ) : late ? (
          <span className="badge bg-warn-soft text-warn">atrasado</span>
        ) : lastOk ? (
          <span className="badge bg-ok-soft text-ok">em dia</span>
        ) : (
          <span className="badge">aguardando o 1º</span>
        )}
      </div>
      {backup ? (
        <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-xs">
          <dt className="text-muted">Último ok</dt>
          <dd className="tabular-nums" title={lastOk ? formatDateTime(lastOk) : undefined}>
            {lastOk ? relativeTime(lastOk) : '—'}
          </dd>
          <dt className="text-muted">Última falha</dt>
          <dd className="tabular-nums">{backup.lastError ? relativeTime(backup.lastError) : '—'}</dd>
          <dt className="text-muted">Alerta se passar de</dt>
          <dd className="tabular-nums">{backup.maxAgeHours} h</dd>
        </dl>
      ) : (
        <p className="text-muted text-xs">{BACKUP_HOOKS_HELP}</p>
      )}
    </section>
  )
}

function UpdatesCard({ updates, onDone }: { updates: AlertsInfo['imageUpdates']; onDone: () => void }) {
  const { can } = useAuth()
  const check = useOpMutation('images.check_updates', {
    success: (out) =>
      out.updates.length ? `${out.updates.length} imagem(ns) com versão nova.` : 'Todas as imagens estão em dia.',
    onSuccess: onDone,
  })
  const list = updates?.updates ?? []
  const shown = list.slice(0, 5)
  return (
    <section className="card flex flex-col gap-2 p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Imagens</h2>
        {list.length > 0 ? (
          <span className="badge">{list.length} com versão nova</span>
        ) : (
          <span className="badge bg-ok-soft text-ok">em dia</span>
        )}
      </div>
      <p className="text-muted text-xs">
        Procura versões novas nos registries a cada 6 h. Não avisa por Telegram na hora: entra no resumo semanal.
        {updates?.checkedAt ? ` Última verificação ${relativeTime(updates.checkedAt)}.` : ''}
      </p>
      {shown.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs">
          {shown.map((u) => (
            <li key={`${u.stack}|${u.service}|${u.image}|${u.containers.join(',')}`} className="min-w-0">
              <span className="font-mono break-all">{u.image}</span>
              <span className="text-muted">
                {u.newTag ? ` → ${u.newTag}${u.major ? ' (versão maior)' : ''}` : ' · build nova'}
              </span>
            </li>
          ))}
          {list.length > shown.length && <li className="text-muted">e mais {list.length - shown.length}…</li>}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/servidor?tab=atualizacoes" className="btn btn-sm">
          Ver atualizações
        </Link>
        {can('containers.control') && (
          <button className="btn btn-sm" disabled={check.isPending} onClick={() => check.mutate({})}>
            {check.isPending ? 'Verificando…' : 'Verificar agora'}
          </button>
        )}
      </div>
    </section>
  )
}

function StacksRemoteCard({ remote, onDone }: { remote: AlertsInfo['stacksRemote'] | null; onDone: () => void }) {
  const { can } = useAuth()
  const key = useOpMutation('stacks.remote_key', {
    success: () => 'Chave gerada. Cadastre no GitHub como deploy key com escrita.',
    onSuccess: onDone,
  })
  const sync = useOpMutation('stacks.remote_sync', {
    success: (out) => (out.ok ? 'Repositório de stacks enviado.' : null),
    onSuccess: onDone,
  })
  return (
    <section className="card flex flex-col gap-2 p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Cópia dos stacks</h2>
        {!remote ? (
          <span className="badge">desligada</span>
        ) : remote.ok === false ? (
          <span className="badge bg-err-soft text-err">falhou</span>
        ) : remote.ok ? (
          <span className="badge bg-ok-soft text-ok">em dia</span>
        ) : (
          <span className="badge">aguardando</span>
        )}
      </div>
      {!remote ? (
        <p className="text-muted text-xs">
          Opcional. O repo de stacks já entra no backup diário (Backrest); isto só manda os composes para um repositório
          git <strong>privado</strong>, se você quiser o histórico num lugar de fora. Para ligar, defina{' '}
          <span className="font-mono break-all">CAPATAZ_STACKS_REMOTE=git@github.com:voce/stacks.git</span> no .env do
          Zelador. Só composes e capataz.json vão; os .env ficam de fora.
        </p>
      ) : (
        <>
          <div className="font-mono text-xs break-all">{remote.url}</div>
          {remote.lastPushAt && (
            <p className="text-muted text-xs">
              Último envio {relativeTime(remote.lastPushAt)}
              {remote.lastSha ? ` · ${remote.lastSha.slice(0, 8)}` : ''}
            </p>
          )}
          {remote.error && (
            <pre className="bg-code-bg text-code-fg max-h-32 overflow-auto rounded-md p-2 text-[11px] whitespace-pre-wrap">
              {remote.error}
            </pre>
          )}
          {remote.publicKey ? (
            <div className="flex flex-col gap-1">
              <div className="label">Deploy key (cadastre com escrita)</div>
              <div className="flex items-start gap-2">
                <pre className="bg-code-bg text-code-fg min-w-0 flex-1 overflow-x-auto rounded-md px-2 py-1 font-mono text-[11px]">
                  {remote.publicKey}
                </pre>
                <CopyButton text={remote.publicKey} />
              </div>
            </div>
          ) : (
            can('users.manage') && (
              <button className="btn btn-sm self-start" disabled={key.isPending} onClick={() => key.mutate({})}>
                Gerar chave
              </button>
            )
          )}
          {can('users.manage') && remote.publicKey && (
            <button className="btn btn-sm self-start" disabled={sync.isPending} onClick={() => sync.mutate({})}>
              {sync.isPending ? 'Enviando…' : 'Enviar agora'}
            </button>
          )}
        </>
      )}
    </section>
  )
}
