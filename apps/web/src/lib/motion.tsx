// Movimento da navegação: transição entre páginas com direção (View Transitions API)
// e números que contam até o valor. Tudo some com "reduzir movimento" ou navegando pelo teclado.
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useNavigate } from 'react-router'
import { SECTIONS } from './navigation'

export const motionAllowed = () =>
  typeof window !== 'undefined' &&
  // data-motion vem de /tema.js: junta a escolha em Ajustes → Conta com o pedido do sistema.
  document.documentElement.dataset.motion !== 'reduce' &&
  document.documentElement.dataset.input !== 'keyboard'

/** Posição de um caminho na "profundidade" do app: seção (ordem do menu) e nível (lista → detalhe). */
function rank(path: string): [number, number] {
  const p = path.replace(/\/+$/, '') || '/'
  const section = /^\/(apps|stacks|containers)(\/|$)/.test(p)
    ? '/apps'
    : (SECTIONS.find((s) => s.to !== '/' && (p === s.to || p.startsWith(`${s.to}/`)))?.to ?? '/')
  const depth = p === '/' ? 0 : p.split('/').length - 1 + (/^\/(stacks|containers)\//.test(p) ? 1 : 0)
  return [Math.max(0, SECTIONS.findIndex((s) => s.to === section)), depth]
}

/** forward: para a direita/para dentro; back: para a esquerda/para fora. */
export function direction(from: string, to: string): 'forward' | 'back' {
  const [sa, da] = rank(from)
  const [sb, db] = rank(to)
  if (sa !== sb) return sb > sa ? 'forward' : 'back'
  return db >= da ? 'forward' : 'back'
}

type Doc = Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void>; skipTransition?: () => void } }

/**
 * Cliques em links internos que mudam de página viram uma transição de vista: a página velha sai
 * para um lado e a nova entra do outro; o menu e o topo ficam parados. Mudança só de ?query (abas,
 * painel de detalhe) segue sem isso: elas têm a própria animação.
 */
export function usePageTransitions() {
  const navigate = useNavigate()
  useEffect(() => {
    const doc = document as Doc
    if (!doc.startViewTransition) return
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!a || a.target === '_blank' || a.hasAttribute('download') || a.origin !== location.origin) return
      if (a.pathname.startsWith('/api/')) return
      if (a.pathname === location.pathname || !motionAllowed()) return
      e.preventDefault()
      const to = a.pathname + a.search + a.hash
      const root = document.documentElement
      root.dataset.navDir = direction(location.pathname, a.pathname)
      // O nome da vista só existe durante a transição: fixo, ele vira "backdrop root" e apaga o vidro dos cartões.
      root.dataset.vt = '1'
      let swapped = false
      const swap = () => {
        if (swapped) return
        swapped = true
        flushSync(() => navigate(to))
      }
      const vt = doc.startViewTransition!(swap)
      vt.finished.finally(() => delete root.dataset.vt)
      // Sem quadros (aba em segundo plano, janela escondida) o navegador nunca chama a troca: navega direto.
      setTimeout(() => {
        if (swapped) return
        vt.skipTransition?.()
        swap()
        delete root.dataset.vt
      }, 250)
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [navigate])
}

/** "37,5%" → conta de 0 (ou do valor anterior) até 37,5, mantendo casas decimais e sufixo. */
export function CountUp({ value, ms = 700 }: { value: string; ms?: number }) {
  const m = /^(-?[\d.]*\d(?:,\d+)?)(.*)$/s.exec(value)
  const target = m ? Number(m[1]!.replace(/\./g, '').replace(',', '.')) : NaN
  const decimals = m?.[1]!.includes(',') ? m[1]!.split(',')[1]!.length : 0
  const suffix = m?.[2] ?? ''
  const from = useRef(0)
  const [shown, setShown] = useState(() => (motionAllowed() ? 0 : target))
  useEffect(() => {
    if (!Number.isFinite(target)) return
    if (!motionAllowed()) {
      from.current = target
      setShown(target)
      return
    }
    const start = performance.now()
    const a = from.current
    let raf = 0
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms)
      const eased = 1 - Math.pow(1 - t, 3)
      setShown(a + (target - a) * eased)
      if (t < 1) raf = requestAnimationFrame(tick)
      else from.current = target
    }
    raf = requestAnimationFrame(tick)
    // Sem quadros (aba em segundo plano) o rAF para: o valor final aparece mesmo assim.
    const settle = setTimeout(() => {
      cancelAnimationFrame(raf)
      from.current = target
      setShown(target)
    }, ms + 150)
    return () => {
      clearTimeout(settle)
      cancelAnimationFrame(raf)
      from.current = target
    }
  }, [target, ms])
  if (!Number.isFinite(target)) return <>{value}</>
  const text = shown.toLocaleString('pt-BR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
  return (
    <>
      <span aria-hidden="true">
        {text}
        {suffix}
      </span>
      <span className="sr-only">{value}</span>
    </>
  )
}
