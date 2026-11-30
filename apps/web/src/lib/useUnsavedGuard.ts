// Aviso antes de sair com alterações não salvas.
// O app usa <BrowserRouter> (sem data router), então `useBlocker` não está disponível: cobrimos
// fechar/recarregar a aba (beforeunload) e cliques em links internos (captura no document, antes
// do handler do <Link>). Voltar/avançar do navegador não é interceptado.
import { useEffect } from 'react'

export function useUnsavedGuard(dirty: boolean, message = 'Há alterações não salvas. Sair mesmo assim?'): void {
  useEffect(() => {
    if (!dirty) return

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }

    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = (e.target as Element | null)?.closest?.('a[href]')
      if (!(a instanceof HTMLAnchorElement)) return
      if (a.target && a.target !== '_self') return
      const url = new URL(a.href, location.href)
      if (url.origin !== location.origin) return
      if (url.pathname === location.pathname) return // mesma página (ex.: troca de aba por query)
      if (!window.confirm(message)) {
        e.preventDefault()
        e.stopPropagation()
      }
    }

    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('click', onClick, true)
    }
  }, [dirty, message])
}
