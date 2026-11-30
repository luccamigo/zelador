// Rede do servidor: portas abertas e quão expostas estão, firewall, Tailscale e testes de conexão.
import { useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { NetListener, NetStatus, NetTestResult } from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { relativeTime } from '../lib/format'
import { useOp, useOpMutation } from '../lib/queries'
import { Empty, ErrorBox, PageHeader, Segmented, Spinner } from '../components/ui'

const EXPOSURE: Record<NetListener['exposure'], { label: string; tone: string; help: string }> = {
  all: { label: 'Todas as interfaces', tone: 'bg-warn-soft text-warn', help: 'Rede de casa, Tailscale e qualquer outra rede ligada ao servidor.' },
  lan: { label: 'Rede de casa', tone: 'bg-info-soft text-info', help: 'Só quem está na mesma rede local.' },
  tailscale: { label: 'Só Tailscale', tone: 'bg-ok-soft text-ok', help: 'Só aparelhos da sua rede Tailscale.' },
  local: { label: 'Só o servidor', tone: 'badge', help: 'Só programas do próprio servidor.' },
}

export function NetworkPage() {
  const q = useOp('net.status', {}, { refetchInterval: 30_000 })
  return (
    <>
      <PageHeader
        title="Rede"
        subtitle="Quem escuta em cada porta e para quem ela está aberta, o firewall, o Tailscale e testes de conexão feitos a partir do servidor."
      />
      {q.isPending && <Spinner label="Lendo a rede do servidor…" />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && (
        <div className="flex flex-col gap-5">
          <Ports listeners={q.data.listeners} />
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Firewall fw={q.data.firewall} />
            <Tailscale ts={q.data.tailscale} />
          </div>
          <Interfaces s={q.data} />
          <ConnectionTest />
        </div>
      )}
    </>
  )
}

function Section({ id, title, aside, children }: { id: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  )
}

function Ports({ listeners }: { listeners: NetListener[] }) {
  const [filter, setFilter] = useState<'expostas' | 'todas'>('expostas')
  const rows = filter === 'todas' ? listeners : listeners.filter((l) => l.exposure === 'all' || l.exposure === 'lan')
  const warnings = listeners.filter((l) => l.warning).length
  const all = listeners.filter((l) => l.exposure === 'all').length
  const lan = listeners.filter((l) => l.exposure === 'lan').length
  return (
    <Section
      id="net-ports"
      title="Portas abertas"
      aside={
        <Segmented
          label="Quais portas"
          options={[
            { id: 'expostas', label: 'Expostas' },
            { id: 'todas', label: `Todas (${listeners.length})` },
          ]}
          value={filter}
          onChange={setFilter}
        />
      }
    >
      <p className="text-muted text-xs">
        {all + lan} porta(s) abertas para fora do servidor e do Tailscale ({all} em todas as interfaces, {lan} só na rede de casa). Na rede de casa isso é
        normal; vira internet só se o roteador encaminhar a porta.
        {warnings > 0 && <strong className="text-warn"> {warnings} com risco de estar na internet.</strong>}
      </p>
      {rows.length === 0 ? (
        <Empty>Nenhuma porta aberta para fora do servidor e do Tailscale.</Empty>
      ) : (
        <ul className="card divide-line divide-y overflow-hidden" aria-label="Portas abertas">
          {rows.map((l) => (
            <li key={`${l.proto}-${l.address}-${l.port}-${l.process}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <span className="w-20 shrink-0 font-mono text-xs">
                {l.port}/{l.proto}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  {l.container ? (
                    <Link to={`/containers/${encodeURIComponent(l.container)}`} className="font-semibold hover:underline">
                      {l.container}
                    </Link>
                  ) : (
                    <strong>{l.process ?? '?'}</strong>
                  )}
                  {l.container && <span className="text-faint text-xs">via {l.process}</span>}
                  <span className="text-faint font-mono text-xs">{l.address}</span>
                </div>
                {l.warning && <div className="text-warn mt-0.5 text-xs">{l.warning}</div>}
              </div>
              <span className={`badge ${EXPOSURE[l.exposure].tone}`} title={EXPOSURE[l.exposure].help}>
                {EXPOSURE[l.exposure].label}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

function Firewall({ fw }: { fw: NetStatus['firewall'] }) {
  return (
    <Section id="net-fw" title="Firewall">
      <div className="card flex flex-col gap-2 p-3 text-sm">
        <div className="flex items-center gap-2">
          <span className={`badge ${fw.active ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn'}`}>{fw.active ? 'ativo' : 'desligado'}</span>
          <span className="text-muted text-xs">{fw.tool === 'none' ? 'nenhum firewall encontrado' : fw.tool}</span>
        </div>
        {fw.rules.length > 0 ? (
          <pre className="bg-code-bg text-code-fg max-h-56 overflow-auto rounded-md p-2 font-mono text-[11px]">{fw.rules.join('\n')}</pre>
        ) : (
          <p className="text-muted text-xs">{fw.active ? 'Sem regras listadas.' : 'Sem firewall, a proteção depende só do que cada programa abre.'}</p>
        )}
        {fw.tool === 'ufw' && (
          <p className="text-faint text-xs">
            Atenção: portas publicadas pelo Docker passam por fora do UFW. Para fechar uma porta de app, troque o bind no compose (ex.: só o IP do Tailscale).
          </p>
        )}
      </div>
    </Section>
  )
}

function Tailscale({ ts }: { ts: NetStatus['tailscale'] }) {
  return (
    <Section id="net-ts" title="Tailscale">
      {!ts ? (
        <Empty>Tailscale não encontrado neste servidor.</Empty>
      ) : (
        <div className="card flex flex-col gap-2 p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`badge ${ts.running ? 'bg-ok-soft text-ok' : 'bg-err-soft text-err'}`}>{ts.running ? 'conectado' : 'desconectado'}</span>
            <strong>{ts.hostname}</strong>
            <span className="text-muted font-mono text-xs">{ts.ips.join(' · ')}</span>
          </div>
          <div className="text-muted text-xs">
            {ts.peersOnline} de {ts.peersTotal} aparelho(s) online
          </div>
          <ul className="flex flex-col gap-1" aria-label="Aparelhos do Tailscale">
            {ts.peers.map((p) => (
              <li key={`${p.name}-${p.ip}`} className="flex flex-wrap items-center gap-2 text-xs">
                <span className={`inline-block h-2 w-2 rounded-full ${p.online ? 'bg-ok' : 'bg-muted/50'}`} aria-label={p.online ? 'online' : 'offline'} />
                <span className="font-semibold">{p.name}</span>
                <span className="text-faint">{p.os}</span>
                <span className="text-faint font-mono">{p.ip}</span>
                {!p.online && p.lastSeen && <span className="text-faint">visto {relativeTime(p.lastSeen)}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  )
}

function Interfaces({ s }: { s: NetStatus }) {
  return (
    <Section id="net-if" title="Interfaces">
      <div className="card flex flex-col gap-1.5 p-3 text-xs">
        {s.interfaces.map((i) => (
          <div key={i.name} className="flex flex-wrap items-center gap-2">
            <span className="w-24 shrink-0 font-mono font-semibold">{i.name}</span>
            <span className={`badge ${i.state === 'UP' ? 'bg-ok-soft text-ok' : ''}`}>{i.state}</span>
            <span className="text-muted min-w-0 font-mono break-all">{i.addresses.join('  ')}</span>
          </div>
        ))}
        {s.defaultRoute && <div className="text-muted mt-1 font-mono break-all">rota padrão: {s.defaultRoute}</div>}
      </div>
    </Section>
  )
}

function ConnectionTest() {
  const { can } = useAuth()
  const [kind, setKind] = useState<'ping' | 'dns' | 'http' | 'tcp'>('ping')
  const [target, setTarget] = useState('')
  const [port, setPort] = useState('')
  const [result, setResult] = useState<NetTestResult | null>(null)
  const test = useOpMutation('net.test', { errorPrefix: () => 'Teste', onSuccess: (out) => setResult(out) })
  if (!can('system.write')) return null
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setResult(null)
    test.mutate({ kind, target: target.trim(), ...(kind === 'tcp' && port ? { port: Number(port) } : {}) })
  }
  return (
    <Section id="net-test" title="Testar conexão a partir do servidor">
      <form className="card flex flex-col gap-3 p-3" onSubmit={submit}>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="Tipo de teste"
            options={[
              { id: 'ping', label: 'Ping' },
              { id: 'dns', label: 'DNS' },
              { id: 'http', label: 'HTTP' },
              { id: 'tcp', label: 'Porta' },
            ]}
            value={kind}
            onChange={setKind}
          />
          <input
            className="input h-9 min-w-0 flex-1 text-sm"
            aria-label="Endereço"
            placeholder={kind === 'http' ? 'https://exemplo.com' : kind === 'dns' ? 'registry-1.docker.io' : '1.1.1.1 ou nome'}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            required
          />
          {kind === 'tcp' && (
            <input className="input h-9 w-24 text-sm" aria-label="Porta" inputMode="numeric" placeholder="porta" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} required />
          )}
          <button className="btn btn-primary btn-sm h-9" disabled={test.isPending || !target.trim()}>
            {test.isPending ? 'Testando…' : 'Testar'}
          </button>
        </div>
        {result && (
          <div className="reveal flex flex-col gap-1.5" role="status">
            <div className={`text-sm font-semibold ${result.ok ? 'text-ok' : 'text-err'}`}>
              {result.ok ? '✓ ' : '✗ '}
              {result.summary}
              {result.ms !== null && <span className="text-muted font-normal"> · {result.ms} ms</span>}
            </div>
            {result.output.length > 0 && (
              <pre className="bg-code-bg text-code-fg max-h-48 overflow-auto rounded-md p-2 font-mono text-[11px] whitespace-pre-wrap break-all">{result.output.join('\n')}</pre>
            )}
          </div>
        )}
      </form>
    </Section>
  )
}
