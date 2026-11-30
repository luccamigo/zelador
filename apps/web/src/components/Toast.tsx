import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

export type ToastKind = 'ok' | 'err' | 'info'
interface ToastItem {
  id: number
  kind: ToastKind
  text: string
  ms: number
}
interface ToastApi {
  push: (t: { kind: ToastKind; text: string; ms?: number }) => void
}

const ToastContext = createContext<ToastApi | null>(null)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const seq = useRef(0)

  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), [])
  const push = useCallback<ToastApi['push']>(
    ({ kind, text, ms }) => {
      const id = ++seq.current
      setItems((xs) => [...xs.slice(-2), { id, kind, text, ms: ms ?? (kind === 'err' ? 7000 : 4000) }])
    },
    [dismiss],
  )
  const value = useMemo(() => ({ push }), [push])

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-stack" aria-live="polite">
        {items.map((t) => (
          <Toast key={t.id} item={t} dismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  )
}

function Toast({ item: t, dismiss }: { item: ToastItem; dismiss: (id: number) => void }) {
  const [closing, setClosing] = useState(false)
  const drag = useRef({ pointer: -1, start: 0, last: 0, time: 0, velocity: 0, y: 0 })
  const remaining = useRef(t.ms)
  const started = useRef(0)
  const timer = useRef<number | undefined>(undefined)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [hidden, setHidden] = useState(document.hidden)
  useEffect(() => {
    const update = () => setHidden(document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  useEffect(() => {
    if (hovered || focused || hidden) return
    started.current = Date.now()
    timer.current = window.setTimeout(() => setClosing(true), remaining.current)
    return () => {
      window.clearTimeout(timer.current)
      remaining.current -= Date.now() - started.current
    }
  }, [hovered, focused, hidden, dismiss, t.id])
  useEffect(() => {
    if (!closing) return
    const timer = window.setTimeout(() => dismiss(t.id), 180)
    return () => window.clearTimeout(timer)
  }, [closing, dismiss, t.id])
  return (
    <div
      role={t.kind === 'err' ? 'alert' : 'status'}
      className={`toast glass-thick toast-${t.kind} ${closing ? 'closing' : ''}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false)
      }}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.pointerType === 'mouse' || (e.target as Element).closest('button,a')) return
        drag.current = { pointer: e.pointerId, start: e.clientY, last: e.clientY, time: e.timeStamp, velocity: 0, y: 0 }
        e.currentTarget.setPointerCapture(e.pointerId)
        e.currentTarget.style.transition = 'none'
        setHovered(true)
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (d.pointer !== e.pointerId) return
        const dt = e.timeStamp - d.time
        if (dt > 0) d.velocity = (e.clientY - d.last) / dt
        d.last = e.clientY
        d.time = e.timeStamp
        d.y = Math.max(0, e.clientY - d.start)
        e.currentTarget.style.transform = `translateY(${d.y}px)`
      }}
      onPointerUp={(e) => {
        const d = drag.current
        if (d.pointer !== e.pointerId) return
        d.pointer = -1
        e.currentTarget.style.removeProperty('transition')
        if (d.y > 44 || d.velocity > 0.11) setClosing(true)
        else e.currentTarget.style.removeProperty('transform')
        setHovered(false)
      }}
      onPointerCancel={(e) => {
        drag.current.pointer = -1
        e.currentTarget.style.removeProperty('transform')
        e.currentTarget.style.removeProperty('transition')
        setHovered(false)
      }}
    >
      <span className="toast-icon" aria-hidden="true">
        {t.kind === 'err' ? '△' : t.kind === 'ok' ? '✓' : 'ⓘ'}
      </span>
      <span className="min-w-0 flex-1 break-words">{t.text}</span>
      <button className="btn btn-ghost" onClick={() => setClosing(true)} aria-label="Fechar">
        ×
      </button>
    </div>
  )
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast fora do ToastProvider')
  return ctx
}
