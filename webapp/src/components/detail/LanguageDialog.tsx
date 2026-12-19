import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { languageParts } from '../player/PlayerControls'
import './LanguageDialog.css'

// Fixed list, verified against app/lib/screens/detail_screen.dart's
// _LanguageOverrideDialog (kAllLanguages).
const LANGUAGES = ['German Dub', 'German Sub', 'English Dub', 'English Sub']

export interface LanguageDialogProps {
  current: string | null
  /** Shown as "Aktuell" when nothing is overridden. */
  effective: string
  seriesTitle: string
  onSelect: (language: string) => void
  onClear: () => void
  onClose: () => void
}

type Row = { kind: 'lang'; lang: string } | { kind: 'clear' } | { kind: 'close' }

export function LanguageDialog({ current, effective, seriesTitle, onSelect, onClear, onClose }: LanguageDialogProps) {
  const rows: Row[] = [
    ...LANGUAGES.map((lang): Row => ({ kind: 'lang', lang })),
    ...(current ? [{ kind: 'clear' } as Row] : []),
    { kind: 'close' },
  ]
  const [index, setIndex] = useState(() => Math.max(0, LANGUAGES.indexOf(current ?? effective)))

  function activate(row: Row) {
    if (row.kind === 'lang') onSelect(row.lang)
    else if (row.kind === 'clear') onClear()
    else onClose()
  }

  // The dialog owns the keyboard / D-pad while open: capture phase +
  // stopImmediatePropagation so the page's FocusEngine underneath never sees
  // the same arrow/Enter press.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const k = e.key
      if (k === 'Escape' || k === 'Backspace') {
        e.preventDefault()
        e.stopImmediatePropagation()
        onClose()
      } else if (k === 'ArrowDown' || k === 'Down') {
        e.preventDefault()
        e.stopImmediatePropagation()
        setIndex((i) => Math.min(rows.length - 1, i + 1))
      } else if (k === 'ArrowUp' || k === 'Up') {
        e.preventDefault()
        e.stopImmediatePropagation()
        setIndex((i) => Math.max(0, i - 1))
      } else if (k === 'Enter' || k === ' ') {
        e.preventDefault()
        e.stopImmediatePropagation()
        activate(rows[index])
      } else if (k.startsWith('Arrow')) {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, rows.length, current])

  return createPortal(
    <div
      className="langdlg-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="langdlg" role="dialog" aria-modal="true" aria-label="Sprache für diese Serie">
        <h3 className="langdlg__title">Sprache für diese Serie</h3>
        <p className="langdlg__sub">
          Wird für {seriesTitle} gemerkt und bei der nächsten Folge automatisch genutzt.
        </p>
        <div className="langdlg__list" role="radiogroup">
          {rows.map((row, i) => {
            const focused = i === index
            if (row.kind === 'lang') {
              const [name, detail] = languageParts(row.lang)
              const isCurrent = row.lang === effective
              return (
                <button
                  key={row.lang}
                  type="button"
                  role="radio"
                  aria-checked={isCurrent}
                  className={'langdlg__opt' + (focused ? ' is-foc' : '') + (isCurrent ? ' cur' : '')}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => activate(row)}
                >
                  <span className="langdlg__radio" />
                  <span className="langdlg__name">
                    {name}
                    <small>{detail}</small>
                  </span>
                  {isCurrent && <span className="langdlg__badge">Aktuell</span>}
                </button>
              )
            }
            return (
              <button
                key={row.kind}
                type="button"
                className={'langdlg__btn' + (focused ? ' is-foc' : '')}
                onMouseEnter={() => setIndex(i)}
                onClick={() => activate(row)}
              >
                {row.kind === 'clear' ? 'Zurücksetzen' : 'Abbrechen'}
              </button>
            )
          })}
        </div>
      </div>
    </div>,
    document.body,
  )
}
