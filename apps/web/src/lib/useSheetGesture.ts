import { useEffect, type RefObject } from 'react'

/** Capture the presentation value on grab, including during an interrupted snap. */
export function useSheetGesture(
  ref: RefObject<HTMLDialogElement | null>,
  enabled: boolean,
  onClose: () => void,
  onGrab: () => void,
) {
  useEffect(() => {
    const el = ref.current
    if (!el || !enabled) return
    const handle = el.querySelector<HTMLElement>('[data-sheet-handle]')
    if (!handle) return
    const full = () => window.innerHeight - 12
    const medium = () => full() - window.innerHeight * 0.56
    const reduced = () => matchMedia('(prefers-reduced-motion:reduce)').matches
    let target = medium(),
      pointer = -1,
      startY = 0,
      origin = 0,
      lastY = 0,
      lastTime = 0,
      velocity = 0,
      moved = false,
      grabbedHandle = false
    const settle = (value: number) => {
      target = value
      el.style.transition = reduced() ? 'none' : 'transform var(--dur-sheet) var(--ease-drawer)'
      el.style.transform = `translateY(${value}px)`
      el.style.setProperty('--sheet-offset', `${value}px`)
      handle.setAttribute('aria-label', value === 0 ? 'Recolher painel' : 'Expandir painel')
      handle.setAttribute('aria-expanded', String(value === 0))
    }
    settle(target)
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0) return
      const fromHandle = handle.contains(e.target as Node)
      grabbedHandle = fromHandle
      const content = el.querySelector<HTMLElement>('.detail-scroll')
      if (
        !fromHandle &&
        (!(e.target instanceof Element) ||
          e.target.closest('button,a,input,textarea,select') ||
          !content?.contains(e.target) ||
          content.scrollTop > 0)
      )
        return
      pointer = e.pointerId
      startY = e.clientY
      lastY = e.clientY
      lastTime = e.timeStamp
      velocity = 0
      moved = false
      origin = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42
      onGrab()
      el.style.transition = 'none'
      el.style.transform = `translateY(${origin}px)`
      if (fromHandle) handle.setPointerCapture(pointer)
    }
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return
      const delta = e.clientY - startY
      if (!moved && Math.abs(delta) < 10) return
      if (!grabbedHandle && !moved && delta < 0) {
        pointer = -1
        return
      }
      if (!el.hasPointerCapture(pointer)) el.setPointerCapture(pointer)
      moved = true
      if (e.cancelable) e.preventDefault()
      const dt = e.timeStamp - lastTime
      if (dt > 0) velocity = (e.clientY - lastY) / dt
      lastY = e.clientY
      lastTime = e.timeStamp
      const raw = origin + delta
      const y = raw < 0 ? (raw * full() * 0.55) / (full() + 0.55 * Math.abs(raw)) : raw
      el.style.transform = `translateY(${y}px)`
    }
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return
      pointer = -1
      if (!moved) {
        settle(target)
        return
      }
      const y = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42
      const projected = y + (velocity * 0.998) / (1 - 0.998)
      if (velocity > 0.11 || projected > medium() + 50) {
        onClose()
        return
      }
      settle(projected < medium() / 2 ? 0 : medium())
    }
    const cancel = () => {
      pointer = -1
      settle(target)
    }
    const click = (e: MouseEvent) => {
      if (moved) {
        e.preventDefault()
        e.stopPropagation()
        moved = false
      } else settle(target === 0 ? medium() : 0)
    }
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', move, { passive: false })
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', cancel)
    handle.addEventListener('click', click)
    return () => {
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', cancel)
      handle.removeEventListener('click', click)
      el.style.removeProperty('transform')
      el.style.removeProperty('transition')
      el.style.removeProperty('--sheet-offset')
    }
  }, [ref, enabled, onClose, onGrab])
}
