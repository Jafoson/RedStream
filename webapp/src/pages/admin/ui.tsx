// Small building blocks shared by the admin dashboard's tabs: KPI tiles, a
// copyable terminal command, a sort control that is a <select> on PC but
// D-pad-friendly chips on TV, and the page's keyboard handling.
import { useEffect, useState, type ReactNode } from 'react'
import { useSuspendFocusEngine } from '../../tv/FocusEngine'
import { useFormFactor } from '../../styles/useFormFactor'

export function KpiRow({ children }: { children: ReactNode }) {
  return <div className="adm-kpis">{children}</div>
}

export function Kpi({
  label,
  value,
  sub,
  tone,
}: {
  label: string
  value: ReactNode
  sub?: ReactNode
  tone?: 'accent' | 'gold' | 'ok' | 'bad'
}) {
  return (
    <div className={'adm-kpi' + (tone ? ' adm-kpi--' + tone : '')}>
      <span className="adm-kpi__label">{label}</span>
      <b className="adm-kpi__value">{value}</b>
      {sub && <span className="adm-kpi__sub">{sub}</span>}
    </div>
  )
}

/** A terminal command in a `$ …` block with a copy button. */
export function CopyCmd({ command, label }: { command: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(t)
  }, [copied])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(true)
    } catch {
      // Clipboard needs a secure context — the command is selectable anyway.
    }
  }

  return (
    <span className="adm-cmd">
      <code className="adm-cmd__text">
        <span className="adm-cmd__prompt" aria-hidden="true">$</span> {command}
      </code>
      <button type="button" className="adm-cmd__copy" onClick={copy} aria-label={`${label ?? 'Befehl'} kopieren`}>
        {copied ? 'Kopiert ✓' : 'Kopieren'}
      </button>
    </span>
  )
}

export function SortControl<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  const form = useFormFactor()
  if (form === 'tv') {
    return (
      <div className="adm-sortchips" role="group" aria-label="Sortieren">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            className={'filter' + (value === o.value ? ' on' : '')}
            aria-pressed={value === o.value}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    )
  }
  return (
    <label className="admin-sort">
      <span>Sortieren</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

// ── Keyboard / D-pad ────────────────────────────────────────────────────────
// The dashboard is plain DOM (buttons, inputs, <details>), not a FocusEngine
// grid, so while it is mounted the engine's global handler is suspended (it
// would swallow Enter on every button). This component takes over: Escape /
// Backspace / the TV remote's Back key leave the page, and on TV the arrow
// keys move real DOM focus to the nearest focusable element in that
// direction. Enter then clicks the focused element natively.

const FOCUSABLE = 'button, input:not([type=hidden]), select, summary, a[href]'
const BACK_KEY_CODES = new Set([10009, 461]) // Tizen, webOS

function focusables(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => {
    if (el.hasAttribute('disabled')) return false
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
  })
}

function nearest(from: HTMLElement, list: HTMLElement[], dx: number, dy: number): HTMLElement | null {
  const a = from.getBoundingClientRect()
  const ax = a.left + a.width / 2
  const ay = a.top + a.height / 2
  let best: HTMLElement | null = null
  let bestScore = Infinity
  for (const el of list) {
    if (el === from) continue
    const b = el.getBoundingClientRect()
    const mx = b.left + b.width / 2 - ax
    const my = b.top + b.height / 2 - ay
    // Distance along the pressed axis (must be ahead) and drift sideways.
    const along = dx !== 0 ? mx * dx : my * dy
    const across = Math.abs(dx !== 0 ? my : mx)
    if (along <= 4) continue
    // Vertical moves may only land on elements that really sit above/below.
    if (dy !== 0 && (dy > 0 ? b.top < a.bottom - a.height / 2 : b.bottom > a.top + a.height / 2)) continue
    if (dx !== 0 && (dx > 0 ? b.left < a.left + a.width / 2 : b.right > a.right - a.width / 2)) continue
    const score = along + across * 2.2
    if (score < bestScore) {
      bestScore = score
      best = el
    }
  }
  return best
}

export function AdminKeys({ onBack, rootSelector }: { onBack: () => void; rootSelector: string }) {
  useSuspendFocusEngine()
  const form = useFormFactor()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      const isBack =
        e.key === 'Escape' ||
        e.key === 'GoBack' ||
        e.key === 'BrowserBack' ||
        BACK_KEY_CODES.has(e.keyCode) ||
        (e.key === 'Backspace' && !typing)
      if (isBack) {
        e.preventDefault()
        onBack()
        return
      }
      if (form !== 'tv') return
      const dir =
        e.key === 'ArrowUp' ? [0, -1] : e.key === 'ArrowDown' ? [0, 1] : e.key === 'ArrowLeft' ? [-1, 0] : e.key === 'ArrowRight' ? [1, 0] : null
      if (!dir) return
      // Left/Right keep moving the caret while typing.
      if (typing && dir[0] !== 0) return
      const root = document.querySelector(rootSelector)
      if (!root) return
      e.preventDefault()
      const list = focusables(root)
      const current = document.activeElement as HTMLElement | null
      let next: HTMLElement | null = null
      if (!current || !root.contains(current) || current === root) {
        next = list[0] ?? null
      } else {
        next = nearest(current, list, dir[0], dir[1])
      }
      if (next) {
        next.focus({ preventScroll: true })
        next.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [form, onBack, rootSelector])

  return null
}
