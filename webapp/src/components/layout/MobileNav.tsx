// Touch-primary replacement for the Sidebar below the 1024px breakpoint
// (styles/breakpoints.ts's SIDEBAR_BREAKPOINT) — a fixed bottom tab bar,
// always mounted but CSS-hidden above that width (see MobileNav.css), so
// there's no remount/re-registration churn crossing the breakpoint.
//
// Five primary tabs (Start · Serien · Anime · Filme · Suche) plus "Mehr",
// which opens a small sheet with Meine Liste, Einstellungen and Profil
// wechseln. Every target is ≥ 48px tall, the active tab gets an accent pill
// AND a heavier label (never colour alone), and the bar respects the
// device's bottom safe-area inset.
//
// Deliberately NOT wired into FocusContext/region:'sidebar' at all — a touch
// tap fires onClick directly; there's no D-pad keydown listener on a
// touchscreen to feed Left/Right sidebar semantics to.
import { useEffect, useState } from 'react'
import { BOTTOM_TABS, MORE_TABS, SIDEBAR_ITEMS, type NavTab } from '../../navigation/tabs'
import { Icon } from './icons'
import './MobileNav.css'

export interface MobileNavProps {
  active: NavTab
  onSelect: (tab: NavTab) => void
  onProfileSwitch: () => void
}

function MoreIcon() {
  return (
    <svg viewBox="0 0 24 24" width={22} height={22} fill="currentColor" aria-hidden="true">
      <circle cx="5.5" cy="12" r="1.9" />
      <circle cx="12" cy="12" r="1.9" />
      <circle cx="18.5" cy="12" r="1.9" />
    </svg>
  )
}

export function MobileNav({ active, onSelect, onProfileSwitch }: MobileNavProps) {
  const [moreOpen, setMoreOpen] = useState(false)
  const moreActive = MORE_TABS.includes(active)

  useEffect(() => {
    if (!moreOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [moreOpen])

  function select(tab: NavTab) {
    setMoreOpen(false)
    onSelect(tab)
  }

  return (
    <>
      {moreOpen && <div className="mobile-nav__scrim" onClick={() => setMoreOpen(false)} />}
      {moreOpen && (
        <div className="mobile-nav__sheet" role="menu" aria-label="Mehr">
          {SIDEBAR_ITEMS.filter((item) => item.tab === 'profile-switch' || MORE_TABS.includes(item.tab as NavTab)).map(
            (item) => (
              <button
                key={item.tab}
                type="button"
                role="menuitem"
                className={'mobile-nav__sheet-item' + (item.tab === active ? ' active' : '')}
                onClick={() => {
                  if (item.tab === 'profile-switch') {
                    setMoreOpen(false)
                    onProfileSwitch()
                  } else select(item.tab)
                }}
              >
                <Icon name={item.icon} w={22} />
                <span>{item.label}</span>
              </button>
            ),
          )}
        </div>
      )}
      <nav className="mobile-nav" aria-label="Hauptnavigation">
        {BOTTOM_TABS.map((item) => (
          <button
            key={item.tab}
            type="button"
            className={'mobile-nav__item' + (item.tab === active ? ' active' : '')}
            aria-current={item.tab === active ? 'page' : undefined}
            onClick={() => select(item.tab)}
          >
            <span className="mobile-nav__ic">
              <Icon name={item.icon} w={22} />
            </span>
            <span className="mobile-nav__label">{item.label}</span>
          </button>
        ))}
        <button
          type="button"
          className={'mobile-nav__item' + (moreActive || moreOpen ? ' active' : '')}
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((o) => !o)}
        >
          <span className="mobile-nav__ic">
            <MoreIcon />
          </span>
          <span className="mobile-nav__label">Mehr</span>
        </button>
      </nav>
    </>
  )
}
