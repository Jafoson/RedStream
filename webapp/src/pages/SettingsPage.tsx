// Grouped, dense settings (mockups/tv|pc|phone "Einstellungen"): every option
// is one big row inside a group panel — title + description left, control
// right (switch with An/Aus text, segmented choice, or action button). Rows
// are the D-pad's vertical stops; segments / switches also work by mouse/touch.
import { useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { getStorageStats } from '../api/library'
import { isDirectStreamEnabled, setDirectStreamEnabled } from '../api/live'
import { getScreenName, isScreenEnabled, setScreenEnabled, setScreenName } from '../cast/screenSettings'
import { useAuth } from '../context/AuthContext'
import { useFocusEngine, useRegisterNav } from '../tv/FocusEngine'
import { useAutoScrollRow } from '../tv/alignRow'
import { getTvOverride, setTvOverride, detectTvFromUA, subscribeTv, type TvOverride } from '../tv/detectTv'
import { isPhoneDevice, setViewOverride } from '../mobile/view'
import './SettingsPage.css'

const REDUCE_MOTION_KEY = 'rstv_reduce_motion'

function isReduceMotion(): boolean {
  try {
    return localStorage.getItem(REDUCE_MOTION_KEY) === '1'
  } catch {
    return false
  }
}

function applyReduceMotion(on: boolean) {
  if (on) document.documentElement.dataset.reduceMotion = '1'
  else delete document.documentElement.dataset.reduceMotion
}

// Applied at import time (App imports this page eagerly) so the preference
// is active from the first screen on, not only after Settings was opened.
applyReduceMotion(isReduceMotion())

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 GB'
  const gb = bytes / 1024 ** 3
  if (gb >= 1024) return `${(gb / 1024).toFixed(2)} TB`
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(0)} MB`
}

const TV_MODES: { value: TvOverride; label: string }[] = [
  { value: null, label: 'Automatisch' },
  { value: 'on', label: 'An' },
  { value: 'off', label: 'Aus' },
]

// Automatisch -> An -> Aus -> Automatisch (what Enter on the row does).
function cycleTvOverride() {
  const current = getTvOverride()
  setTvOverride(current === null ? 'on' : current === 'on' ? 'off' : null)
}

function tvModeHint(): string {
  const override = getTvOverride()
  if (override === 'on') return 'Manuell aktiviert.'
  if (override === 'off') return 'Manuell deaktiviert.'
  return detectTvFromUA(navigator.userAgent)
    ? 'Dieses Gerät wurde automatisch als Fernseher erkannt.'
    : 'Dieses Gerät wurde nicht als Fernseher erkannt.'
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="settings-block">
      <div className="section-head">
        <div className="section-title">
          <span className="bar" />
          {title}
        </div>
      </div>
      <div className="panel settings-group">{children}</div>
    </section>
  )
}

function Switch({ on }: { on: boolean }) {
  return (
    <span className="sw" aria-hidden="true">
      <span className="sw__label">{on ? 'An' : 'Aus'}</span>
      <span className={'sw__track' + (on ? ' on' : '')}>
        <span className="sw__knob" />
      </span>
    </span>
  )
}

export function SettingsPage() {
  const { logout } = useAuth()
  const navigate = useNavigate()
  const { focus, setFocus } = useFocusEngine()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const { data, isError } = useQuery({ queryKey: ['storage-stats'], queryFn: getStorageStats })
  // Re-renders whenever the TV override changes (also from the segments below).
  const tvOverride = useSyncExternalStore(subscribeTv, getTvOverride)
  const [directStream, setDirectStream] = useState(isDirectStreamEnabled)
  const [reduceMotion, setReduceMotion] = useState(isReduceMotion)
  const [screenOn, setScreenOn] = useState(isScreenEnabled)
  const [screenName, setScreenNameState] = useState(getScreenName)
  const nameInputRef = useRef<HTMLInputElement>(null)
  // Only on a phone that was switched to this (TV) layout: the way back.
  const [phone] = useState(isPhoneDevice)

  const toggleScreen = () =>
    setScreenOn((on) => {
      setScreenEnabled(!on)
      return !on
    })
  const toggleDirectStream = () =>
    setDirectStream((on) => {
      setDirectStreamEnabled(!on)
      return !on
    })
  const toggleReduceMotion = () =>
    setReduceMotion((on) => {
      try {
        localStorage.setItem(REDUCE_MOTION_KEY, on ? '0' : '1')
      } catch {
        // not persisted (private mode) — still applied for this session
      }
      applyReduceMotion(!on)
      return !on
    })

  // Visual order == D-pad order; indices are derived from this list so a
  // conditional row (phone) can never leave a gap.
  const rows: { key: string; run: () => void }[] = [
    { key: 'tv', run: cycleTvOverride },
    ...(phone ? [{ key: 'phone', run: () => setViewOverride(null) }] : []),
    { key: 'motion', run: toggleReduceMotion },
    { key: 'stream', run: toggleDirectStream },
    { key: 'screen', run: toggleScreen },
    { key: 'name', run: () => nameInputRef.current?.focus() },
    { key: 'revoke', run: logout },
    { key: 'admin', run: () => navigate('/verwaltung') },
  ]
  const idx = (key: string) => rows.findIndex((r) => r.key === key)

  useRegisterNav(
    rows.map(() => 1),
    (row) => rows[row]?.run(),
    [phone],
  )
  useAutoScrollRow(scrollerRef)

  function rowProps(key: string) {
    const i = idx(key)
    const focused = focus.region === 'content' && focus.row === i
    return {
      className: 'srow row-anchor' + (focused ? ' is-foc' : ''),
      'data-row': i,
      onMouseEnter: (e: { clientX: number; clientY: number }) => setFocus({ region: 'content', row: i, col: 0 }, e),
    }
  }

  const modeOf = (v: TvOverride) => (v === tvOverride ? ' on' : '')

  return (
    <div className="scroller" ref={scrollerRef}>
      <div className="grid-head">
        <div className="grid-eyebrow">REDSTREAM</div>
        <h1 className="grid-h1">Einstellungen</h1>
      </div>

      <Group title="Speicher">
        {(data?.roots ?? []).map((root) => {
          const used = Math.max(root.disk_used_bytes, root.downloads_bytes)
          const total = Math.max(root.disk_total_bytes, used, 1)
          const other = Math.max(used - root.downloads_bytes, 0)
          return (
            <div key={root.label + root.path} className="storage">
              <div className="storage__head">
                <span className="storage__name">{root.label}</span>
                <span className="storage__path">{root.path}</span>
                <span className="storage__free">Frei {formatBytes(root.disk_free_bytes)}</span>
              </div>
              <div
                className="storage__bar"
                role="img"
                aria-label={`RedStream ${formatBytes(root.downloads_bytes)}, Sonstiges ${formatBytes(other)}, frei ${formatBytes(root.disk_free_bytes)}`}
              >
                <span className="storage__seg storage__seg--rs" style={{ width: `${(root.downloads_bytes / total) * 100}%` }} />
                <span className="storage__seg storage__seg--other" style={{ width: `${(other / total) * 100}%` }} />
              </div>
              <div className="storage__legend">
                <span>
                  <i className="dot dot--rs" /> RedStream {formatBytes(root.downloads_bytes)}
                </span>
                <span>
                  <i className="dot dot--other" /> Sonstiges {formatBytes(other)}
                </span>
                <span className="storage__total">Gesamt {formatBytes(root.disk_total_bytes)}</span>
              </div>
            </div>
          )
        })}
        {!data && !isError && <div className="settings-note">Speicher wird ermittelt …</div>}
        {isError && <div className="settings-note">Speicherangaben konnten nicht geladen werden.</div>}
        {data && (data.roots?.length ?? 0) > 1 && (
          <div className="storage__sum">Alle Downloads zusammen: {formatBytes(data.total_downloads_bytes)}</div>
        )}
      </Group>

      <Group title="Anzeige">
        <div {...rowProps('tv')} onClick={cycleTvOverride}>
          <div className="srow__tx">
            <h4>TV-Modus</h4>
            <p>
              Größere Kacheln, weniger Spalten und D-Pad-Navigation für den Fernseher. {tvModeHint()}
            </p>
          </div>
          <div className="seg" role="radiogroup" aria-label="TV-Modus">
            {TV_MODES.map((m) => (
              <button
                key={m.label}
                type="button"
                role="radio"
                aria-checked={m.value === tvOverride}
                className={'seg__opt' + modeOf(m.value)}
                onClick={(e) => {
                  e.stopPropagation()
                  setTvOverride(m.value)
                }}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
        {phone && (
          <div {...rowProps('phone')} onClick={() => setViewOverride(null)}>
            <div className="srow__tx">
              <h4>Handy-Ansicht</h4>
              <p>Zurück zur Oberfläche für Smartphones mit Tabs unten.</p>
            </div>
            <button type="button" className="btn btn-ghost" tabIndex={-1}>
              Zur Handy-Ansicht wechseln
            </button>
          </div>
        )}
        <div {...rowProps('motion')} onClick={toggleReduceMotion} role="switch" aria-checked={reduceMotion}>
          <div className="srow__tx">
            <h4>
              Bewegung reduzieren <span className="badge-s">Vorschlag</span>
            </h4>
            <p>Schaltet Zoom- und Übergangsanimationen aus; der Fokusrahmen bleibt sichtbar.</p>
          </div>
          <Switch on={reduceMotion} />
        </div>
      </Group>

      <Group title="Wiedergabe">
        <div {...rowProps('stream')} onClick={toggleDirectStream} role="switch" aria-checked={directStream}>
          <div className="srow__tx">
            <h4>Direkt streamen</h4>
            <p>
              Noch nicht heruntergeladene Folgen starten sofort und werden direkt vom Anbieter gestreamt. Klappt das
              bei einer Folge nicht, wird sie wie bisher heruntergeladen.
            </p>
          </div>
          <Switch on={directStream} />
        </div>
      </Group>

      <Group title="Verbindung">
        <div {...rowProps('screen')} onClick={toggleScreen} role="switch" aria-checked={screenOn}>
          <div className="srow__tx">
            <h4>Als Bildschirm verfügbar</h4>
            <p>
              Dieser Browser erscheint in der RedStream-App unter „Auf TV abspielen“; die App kann hier Folgen
              starten, pausieren und spulen.
            </p>
          </div>
          <Switch on={screenOn} />
        </div>
        <label {...rowProps('name')}>
          <div className="srow__tx">
            <h4>Name in der App</h4>
            <p>So heißt dieser Bildschirm in der Cast-Liste.</p>
          </div>
          <input
            ref={nameInputRef}
            className="text-input srow__input"
            value={screenName}
            maxLength={60}
            placeholder="z. B. TV Wohnzimmer"
            aria-label="Name in der App"
            onChange={(e) => setScreenNameState(e.target.value)}
            onBlur={() => {
              setScreenName(screenName)
              setScreenNameState(getScreenName())
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
          />
        </label>
        <div {...rowProps('revoke')} onClick={logout}>
          <div className="srow__tx">
            <h4>Zugriff widerrufen</h4>
            <p>Dieser Browser ist über die Geräte-Freigabe verbunden. Danach muss er am Server neu bestätigt werden.</p>
          </div>
          <button type="button" className="btn btn-danger" tabIndex={-1}>
            Zugriff widerrufen
          </button>
        </div>
      </Group>

      <Group title="Verwaltung">
        <div {...rowProps('admin')} onClick={() => navigate('/verwaltung')}>
          <div className="srow__tx">
            <h4>Admin-Bereich</h4>
            <p>
              Geräte freigeben oder sperren, Downloads und Bibliothek verwalten und den Verlauf aller Profile
              ansehen. Braucht eine zusätzliche Freigabe im Server-Terminal.
            </p>
          </div>
          <button type="button" className="btn btn-ghost" tabIndex={-1}>
            Öffnen
          </button>
        </div>
      </Group>
      <div style={{ height: 40 }} />
    </div>
  )
}
