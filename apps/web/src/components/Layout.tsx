import { Fragment, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, Outlet, useLocation, useNavigate } from 'react-router'
import { LOCAL_HOST_ID, ROLE_LABELS } from '@capataz/shared'
import { useAuth, useMe } from '../auth/AuthContext'
import { useHost, useHosts } from '../lib/host'
import { useOp } from '../lib/queries'
import { panelRoute, SECTIONS, sectionFor } from '../lib/navigation'
import { useAlerts } from '../pages/AlertsPage'
import { usePendingConfirmations } from '../pages/ConfirmationsPage'
import { OfflineHost } from './RemoteHost'
import { HostPicker } from './HostPicker'
import { Logo } from './Logo'
import { Spinner } from './ui'
import { usePageTransitions } from '../lib/motion'
import { CommandPalette } from './CommandPalette'
export { Logo } from './Logo'

export function Icon({ d }: { d: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  )
}

export function Layout() {
  const me = useMe()
  const { role, can, canPanel, logout } = useAuth()
  const { hostId, setHostId, offline } = useHost()
  const location = useLocation()
  usePageTransitions()
  const navigate = useNavigate()
  const hosts = useHosts()
  const host = useOp(
    'host.info',
    {},
    { staleTime: 60_000, refetchInterval: 60_000, enabled: can('system.read') && !offline },
  )
  const alerts = useAlerts(can('metrics.read') && !offline)
  const pending = usePendingConfirmations()
  const [menu, setMenu] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const avatar = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const previous = useRef(location.pathname)
  const desktopNav = useRef<HTMLElement>(null)
  const mobileNav = useRef<HTMLElement>(null)
  const current = hosts.data?.find((h) => h.id === hostId)
  const items = SECTIONS.filter((i) => i.visible(can, canPanel))
  const active = sectionFor(location.pathname)
  const panel = panelRoute(location.pathname, location.search, canPanel('audit.read.own') || canPanel('audit.read.all'))
  const firing = alerts.data?.alerts.filter((a) => a.status === 'firing' && a.severity !== 'info').length ?? 0
  const confirmations = pending.data?.length ?? 0
  const notice = [
    firing ? `${firing} ${firing === 1 ? 'alerta disparando' : 'alertas disparando'}` : '',
    confirmations ? `${confirmations} ${confirmations === 1 ? 'confirmação pendente' : 'confirmações pendentes'}` : '',
  ]
    .filter(Boolean)
    .join(', ')
  const critical = !!offline || alerts.data?.alerts.some((a) => a.status === 'firing' && a.severity === 'critical')
  useLayoutEffect(() => {
    const update = () => {
      for (const ref of [desktopNav, mobileNav]) {
        const nav = ref.current
        const link = nav?.querySelector<HTMLElement>('[aria-current=page]')
        if (nav && link) {
          nav.style.setProperty('--nav-x', `${link.offsetLeft}px`)
          nav.style.setProperty('--nav-y', `${link.offsetTop}px`)
          nav.style.setProperty('--nav-w', `${link.offsetWidth}px`)
          nav.style.setProperty('--nav-h', `${link.offsetHeight}px`)
        }
      }
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [active, items.length])

  useEffect(() => {
    if (hosts.data && hostId !== LOCAL_HOST_ID && !hosts.data.some((h) => h.id === hostId)) setHostId(LOCAL_HOST_ID)
  }, [hosts.data, hostId, setHostId])
  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 4)
    window.addEventListener('scroll', update, { passive: true })
    return () => window.removeEventListener('scroll', update)
  }, [])
  useEffect(() => {
    setMenu(false)
    if (previous.current === location.pathname) return
    previous.current = location.pathname
    const observer = new MutationObserver(() => focus())
    const focus = () => {
      const heading = [...document.querySelectorAll<HTMLElement>('main h1')].find((h) => h.getClientRects().length)
      if (!heading) return false
      heading.tabIndex = -1
      heading.focus()
      observer.disconnect()
      return true
    }
    if (!focus())
      observer.observe(document.querySelector('main') ?? document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'hidden'],
      })
    return () => observer.disconnect()
  }, [location.pathname])
  useEffect(() => {
    if (!menu) return
    menuRef.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus()
    const close = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node) && !avatar.current?.contains(e.target as Node)) setMenu(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [menu])

  const switchHost = (id: string) => {
    if (id === hostId) return
    setHostId(id)
    if (
      /^\/(containers|stacks)\//.test(location.pathname) ||
      (/^\/apps\//.test(location.pathname) && location.pathname !== '/apps/new')
    )
      navigate('/apps')
    else if (location.pathname === '/apps') navigate('/apps', { replace: true })
  }
  const nav = (mobile: boolean) => (
    <nav
      ref={mobile ? mobileNav : desktopNav}
      className={mobile ? 'bottom-nav glass' : 'nav-island glass'}
      aria-label={mobile ? 'Navegação mobile' : 'Navegação principal'}
    >
      {!mobile && (
        <div className="island-mark">
          <Logo markOnly />
        </div>
      )}
      <span className="nav-highlight" aria-hidden="true" />
      {items
        .filter((i) => !mobile || i.to !== '/ajustes')
        .map((i) => (
          <Link
            key={i.to}
            to={i.to}
            aria-label={i.label}
            aria-current={active === i.to ? 'page' : undefined}
            className="nav-item"
          >
            <Icon d={i.icon} />
            <span className={mobile ? 'nav-label' : 'nav-tooltip'} aria-hidden={!mobile}>
              {i.label}
            </span>
            {i.to === '/' && notice && (
              <span className={`nav-notice ${critical ? 'critical' : ''}`} aria-label={notice} />
            )}
          </Link>
        ))}
    </nav>
  )
  return (
    <div
      className={`app-shell ${location.pathname === '/apps' && (new URLSearchParams(location.search).has('sel') || new URLSearchParams(location.search).has('ct')) ? 'has-detail' : ''}`}
    >
      <a
        className="skip-link"
        href="#conteudo"
        onClick={(e) => {
          e.preventDefault()
          const h = document.querySelector<HTMLElement>('main h1') ?? document.querySelector<HTMLElement>('main')
          if (h) {
            h.tabIndex = -1
            h.focus()
          }
        }}
      >
        Pular para o conteúdo
      </a>
      {nav(false)}
      {nav(true)}
      <CommandPalette />
      <header className={`top-bar ${scrolled ? 'is-scrolled' : ''}`}>
        <span className="mobile-mark">
          <Logo markOnly />
        </span>
        <HostPicker
          hosts={hosts.data ?? []}
          hostId={hostId}
          name={host.data?.hostname ?? current?.name ?? 'servidor local'}
          onSelect={switchHost}
          error={hosts.error}
          retry={() => void hosts.refetch()}
        />
        <button
          className="command-trigger glass"
          onClick={() => document.dispatchEvent(new Event('zelador:commands'))}
          aria-label="Buscar ou agir"
        >
          <Icon d="M21 21l-5-5M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14" />
          <span>Buscar ou agir</span>
          <kbd>Ctrl K</kbd>
        </button>
        <div className="avatar-wrap">
          <button
            ref={avatar}
            className="avatar glass"
            aria-label={`Conta de ${me.username}`}
            aria-haspopup="menu"
            aria-expanded={menu}
            onClick={() => setMenu((v) => !v)}
          >
            {me.username.slice(0, 2).toLocaleUpperCase('pt-BR')}
          </button>
          {menu && (
            <div
              ref={menuRef}
              role="menu"
              aria-label="Conta"
              className="avatar-menu glass"
              onKeyDown={(e) => {
                const nodes = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]')]
                const index = nodes.indexOf(document.activeElement as HTMLElement)
                if (e.key === 'Escape') {
                  setMenu(false)
                  avatar.current?.focus()
                } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  nodes[(index + (e.key === 'ArrowDown' ? 1 : -1) + nodes.length) % nodes.length]?.focus()
                }
              }}
            >
              <p className="px-3 py-2">
                <strong>{me.username}</strong>
                <small className="block text-muted">{role ? ROLE_LABELS[role] : 'sem papel'}</small>
              </p>
              <Link role="menuitem" to="/ajustes?tab=conta" onClick={() => setMenu(false)}>
                Minha conta
              </Link>
              <Link role="menuitem" to="/ajustes" onClick={() => setMenu(false)}>
                Ajustes
              </Link>
              <button role="menuitem" onClick={() => void logout()}>
                Sair
              </button>
            </div>
          )}
        </div>
      </header>
      {offline && panel && (
        <div className="host-warning" role="status">
          {current?.name ?? hostId} está fora do ar. As páginas deste servidor ficam indisponíveis até ele voltar.
        </div>
      )}
      {!offline && current?.status === 'offline' && !current.local && (
        <div className="host-warning" role="status">
          O último contato com {current.name} falhou{current.lastError ? `: ${current.lastError}` : ''}. Os dados podem
          não carregar.
        </div>
      )}
      <main id="conteudo" tabIndex={-1} className="page-content">
        {offline && !panel ? (
          <OfflineHost message={offline} />
        ) : (
          <Fragment key={hostId}>
            {/* Uma "vista" por endereço: trocar de página anima a entrada do conteúdo; o menu fica parado.
                A query (?tab=, ?sel=) não conta: abas e o painel de detalhe têm a própria animação. */}
            <div key={location.pathname} className="route-view">
              <Suspense
                fallback={
                  <div className="lazy-fallback">
                    <Spinner />
                  </div>
                }
              >
                <Outlet />
              </Suspense>
            </div>
          </Fragment>
        )}
      </main>
    </div>
  )
}
