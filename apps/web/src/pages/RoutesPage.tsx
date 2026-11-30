// Endereços HTTPS: todos os https://<nome>.<domínio> dos apps e como fazer os aparelhos confiarem no certificado.
import { Link } from 'react-router'
import { useAppRoutes } from '../lib/queries'
import { Empty, ErrorBox, PageHeader, Spinner } from '../components/ui'

export function RoutesPage() {
  const q = useAppRoutes()
  const header = (
    <PageHeader
      title="Endereços HTTPS"
      subtitle="Cada app pode ganhar um endereço https://<nome>.<domínio>, servido pelo Caddy do Zelador com certificado da CA interna dele. Os endereços são criados na aba Endereços de cada stack."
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
  const { enabled, domain, caUrl, routes } = q.data
  const fqdn = (name: string) => `${name}.${domain ?? '<domínio>'}`

  return (
    <>
      {header}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="flex min-w-0 flex-col gap-4">
          {!enabled && (
            <div className="card bg-warn-soft text-warn p-3 text-sm">
              Endereços HTTPS estão desligados neste servidor (falta o domínio dos apps ou a pasta do Caddy na
              configuração do Zelador).
            </div>
          )}
          {domain && (
            <div className="card flex flex-col gap-1 p-3 text-sm">
              <div>
                Domínio: <span className="font-mono break-all">{domain}</span>
              </div>
              {domain.endsWith('sslip.io') && (
                <p className="text-muted text-xs">
                  O sslip.io é um DNS público que responde o IP escrito no próprio nome (
                  {domain.replace('.sslip.io', '').replaceAll('-', '.')}): não precisa configurar DNS. O endereço só
                  abre em aparelhos que alcançam esse IP (no Tailscale).
                </p>
              )}
            </div>
          )}

          <section aria-labelledby="routes-all" className="flex flex-col gap-2">
            <h2 id="routes-all" className="text-muted text-xs font-semibold ">
              Endereços {routes.length > 0 && `(${routes.length})`}
            </h2>
            {routes.length === 0 ? (
              <Empty>
                Nenhum endereço ainda. Abra um stack e use a aba{' '}
                <Link to="/apps" className="text-accent hover:underline">
                  Endereços
                </Link>
                .
              </Empty>
            ) : (
              <ul className="card divide-line divide-y overflow-hidden" aria-label="Endereços HTTPS">
                {routes.map((r) => (
                  <li key={r.host} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                    <a
                      href={r.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-accent min-w-0 flex-1 font-mono break-all hover:underline"
                    >
                      {r.url}
                    </a>
                    <span className="text-muted text-xs">
                      <Link
                        to={`/stacks/${encodeURIComponent(r.stack)}?tab=routes`}
                        className="text-fg font-mono hover:underline"
                      >
                        {r.stack}
                      </Link>{' '}
                      → <span className="font-mono">{r.upstream}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="routes-apps" className="card flex flex-col gap-1.5 p-3 text-sm">
            <h2 id="routes-apps" className="font-semibold">
              Avise o app do endereço novo
            </h2>
            <p className="text-muted text-xs">
              Alguns apps só funcionam direito (login, links, WebSocket) quando sabem o próprio endereço. Troque nas
              variáveis do app e aplique:
            </p>
            <ul className="flex list-disc flex-col gap-1 pl-5 text-xs">
              <li>
                Vaultwarden: <span className="font-mono break-all">DOMAIN=https://{fqdn('vaultwarden')}</span>
              </li>
              <li>
                Homepage: inclua <span className="font-mono break-all">{fqdn('homepage')}</span> em{' '}
                <span className="font-mono">HOMEPAGE_ALLOWED_HOSTS</span>
              </li>
              <li>Outros costumam chamar de “URL base”, “external URL” ou “public URL”.</li>
            </ul>
          </section>
        </div>

        <aside className="card flex h-fit min-w-0 flex-col gap-3 p-3 text-sm" aria-labelledby="routes-trust">
          <h2 id="routes-trust" className="font-semibold">
            Confiar no certificado
          </h2>
          <p className="text-muted text-xs">
            Os certificados vêm da CA interna do Zelador. Instale a CA uma vez em cada aparelho e todos os endereços
            abrem sem aviso de segurança.
          </p>
          <a href={caUrl} download="capataz-ca.pem" className="btn btn-primary self-start">
            Baixar o certificado da CA
          </a>
          <div>
            <h3 className="mb-1 text-xs font-semibold">macOS</h3>
            <ol className="text-muted flex list-decimal flex-col gap-0.5 pl-5 text-xs">
              <li>Abra o arquivo baixado: ele vai para o Acesso às Chaves (Keychain).</li>
              <li>Dê dois cliques no certificado do Zelador e abra “Confiar”.</li>
              <li>Em “Ao usar este certificado”, escolha “Sempre confiar” e feche (pede a senha do Mac).</li>
            </ol>
          </div>
          <div>
            <h3 className="mb-1 text-xs font-semibold">iPhone e iPad</h3>
            <ol className="text-muted flex list-decimal flex-col gap-0.5 pl-5 text-xs">
              <li>Abra este painel no Safari e toque em “Baixar o certificado da CA”; permita baixar o perfil.</li>
              <li>
                Em Ajustes, toque em “Perfil Transferido” (ou Geral &gt; VPN e Gerenciamento de Dispositivos) e instale.
              </li>
              <li>
                Depois, em Ajustes &gt; Geral &gt; Sobre &gt; Ajustes de Certificados Confiáveis, ligue o certificado do
                Zelador.
              </li>
            </ol>
          </div>
          <div>
            <h3 className="mb-1 text-xs font-semibold">Android</h3>
            <ol className="text-muted flex list-decimal flex-col gap-0.5 pl-5 text-xs">
              <li>Baixe o arquivo.</li>
              <li>
                Em Configurações &gt; Segurança &gt; Mais configurações &gt; Criptografia e credenciais &gt; Instalar um
                certificado, escolha “Certificado de CA” e o arquivo (o caminho muda um pouco por fabricante).
              </li>
              <li>O Chrome passa a confiar; alguns apps Android só aceitam as CAs do sistema.</li>
            </ol>
          </div>
          <p className="text-muted text-xs">
            Firefox usa a lista própria: Configurações &gt; Privacidade e Segurança &gt; Certificados &gt; Importar.
          </p>
        </aside>
      </div>
    </>
  )
}
