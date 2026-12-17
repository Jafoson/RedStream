// Horizontal rail. Scrolling is native (mouse wheel — including
// shift+wheel/trackpad for horizontal — and drag), so it behaves like any
// other scrollable row on desktop. Only deliberate keyboard/D-pad navigation
// programmatically scrolls the focused card into view — mouse hover updates
// which card is "focused" (for click/Enter semantics and the accent glow)
// but must never itself yank the rail around.
//
// TV: the track runs off the right edge on purpose ("peek") so it's obvious
// there's more; `scroll-padding` keeps the focused card clear of that edge.
// PC: hover-revealed ‹ › buttons page the rail with the mouse.
import { useEffect, useRef, type ReactNode } from 'react'
import { useFocusEngine } from '../../tv/FocusEngine'
import { Icon } from './icons'
import './Rail.css'

export interface RailProps {
  title: string
  rowIndex: number
  itemCount: number
  /** Small count/caption next to the title, e.g. "5 Titel". */
  meta?: string
  /** Optional right-aligned element in the header (link/button). */
  action?: ReactNode
  /** `wide` = landscape continue-watching cards (taller rhythm). */
  variant?: 'poster' | 'wide'
  children: ReactNode
}

export function Rail({ title, rowIndex, itemCount, meta, action, variant = 'poster', children }: RailProps) {
  const { focus } = useFocusEngine()
  const trackRef = useRef<HTMLDivElement>(null)

  const rowFocused = focus.region === 'content' && focus.row === rowIndex
  const col = rowFocused ? focus.col : null

  useEffect(() => {
    if (col == null || focus.origin !== 'keyboard') return
    const track = trackRef.current
    const card = track?.children[col] as HTMLElement | undefined
    card?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [col, focus.origin, itemCount])

  function page(dir: -1 | 1) {
    const track = trackRef.current
    if (!track) return
    track.scrollBy({ left: dir * track.clientWidth * 0.85, behavior: 'smooth' })
  }

  return (
    <section className={'section row-anchor rail-section rail-section--' + variant} data-row={rowIndex}>
      <div className="section-head">
        <h2 className="section-title">
          <span className="bar" />
          {title}
          {meta && <small className="section-meta">{meta}</small>}
        </h2>
        {action}
      </div>
      <div className="rail-wrap">
        <div className="rail" ref={trackRef}>
          {children}
        </div>
        <button type="button" tabIndex={-1} className="rail-arrow rail-arrow--prev" aria-label="Zurück blättern" onClick={() => page(-1)}>
          <Icon name="chevL" w={22} />
        </button>
        <button type="button" tabIndex={-1} className="rail-arrow rail-arrow--next" aria-label="Weiter blättern" onClick={() => page(1)}>
          <Icon name="chevR" w={22} />
        </button>
      </div>
    </section>
  )
}
