import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export function InfoButton({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const button = trigger.current,
      panel = popup.current
    if (!open || !button || !panel) return
    function place() {
      if (!button || !panel) return
      const rect = button.getBoundingClientRect()
      if (rect.bottom < 0 || rect.top > window.innerHeight) {
        panel.hidePopover()
        return
      }
      const margin = 12
      const left = Math.max(
        margin,
        Math.min(
          rect.left + rect.width / 2 - panel.offsetWidth / 2,
          document.documentElement.clientWidth - panel.offsetWidth - margin,
        ),
      )
      const below = rect.bottom + 6
      const limit = window.innerHeight - panel.offsetHeight - margin
      const top =
        below <= limit
          ? below
          : Math.max(margin, Math.min(limit, rect.top - panel.offsetHeight - 6))
      panel.style.left = left + 'px'
      panel.style.top = top + 'px'
    }
    place()
    panel.focus({ preventScroll: true })
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])
  return (
    <>
      <button
        className="info-button"
        type="button"
        ref={trigger}
        popoverTarget={id}
        aria-label={'Información sobre ' + title}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        >
          <circle cx="10" cy="10" r="8.2" />
          <path d="M10 9.2v4.6M10 6.2v.1" strokeWidth="2" />
        </svg>
      </button>
      {createPortal(
        <div
          id={id}
          role="dialog"
          aria-labelledby={id + '-title'}
          aria-describedby={id + '-text'}
          popover="auto"
          ref={popup}
          tabIndex={-1}
          className="info-popup"
          onToggle={(e) => setOpen(e.newState === 'open')}
        >
          {open && (
            <>
              <strong id={id + '-title'}>{title}</strong>
              <button
                type="button"
                aria-label="Cerrar ayuda"
                popoverTarget={id}
                popoverTargetAction="hide"
              >
                ×
              </button>
              <div id={id + '-text'}>{children}</div>
            </>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}
