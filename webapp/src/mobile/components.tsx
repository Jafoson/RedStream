// Building blocks of the phone view (look of the native iOS/Android apps).
import { Fragment, createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { getActiveProfileId } from '../api/client'
import { getWatchlistEnriched } from '../api/watchlist'
import { getScreens, useCast } from './CastContext'
import { epCode, formatTime } from './format'
import { MIcon, type MIconName } from './icons'
import type { CastScreen, PlayItem } from './types'

// ── Toast ───────────────────────────────────────────────────────────────────

const ToastCtx = createContext<(text: string) => void>(() => {})

export function MToastProvider({ children }: { children: ReactNode }) {
  const [text, setText] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const show = useCallback((t: string) => {
    setText(t)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setText(null), 3500)
  }, [])
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {text && (
        <div className="m-toast" role="status">
          {text}
        </div>
      )}
    </ToastCtx.Provider>
  )
}

export function useMToast() {
  return useContext(ToastCtx)
}

// ── Playback routing ────────────────────────────────────────────────────────

/** Plays an episode on the selected TV, or opens the phone player. */
export function usePlay() {
  const cast = useCast()
  const navigate = useNavigate()
  const toast = useMToast()
  return useCallback(
    (item: PlayItem, forcePhone = false) => {
      const target = cast.target
      if (target && !forcePhone) {
        cast
          .play(item)
          .then(() => toast(`Wird geöffnet auf ${target.name}: ${item.seriesTitle} ${epCode(item.season, item.episodeNumber)}`))
          .catch((e: unknown) => {
            cast.select(null)
            navigate('/abspielen', { state: item })
            toast(`${target.name} nicht erreichbar: ${e instanceof Error ? e.message : e}`)
          })
      } else {
        navigate('/abspielen', { state: item })
      }
    },
    [cast, navigate, toast],
  )
}

export function openSeries(navigate: ReturnType<typeof useNavigate>, url: string, title: string) {
  navigate(`/serie?url=${encodeURIComponent(url)}&title=${encodeURIComponent(title)}`)
}

// ── Chrome ──────────────────────────────────────────────────────────────────

export function TopBar({
  title,
  large = true,
  back,
  logo,
  action,
}: {
  title: string
  large?: boolean
  back?: boolean
  /** Start tab: brand wordmark instead of the plain title. */
  logo?: boolean
  /** Extra button(s) left of the cast button. */
  action?: ReactNode
}) {
  const navigate = useNavigate()
  const cast = useCast()
  return (
    <header className={'m-topbar' + (large ? ' m-topbar--large' : '')}>
      {back && (
        <button
          type="button"
          className="m-icon-btn"
          aria-label="Zurück"
          onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate('/'))}
        >
          <MIcon name="back" />
        </button>
      )}
      {logo ? (
        <h1 className="m-topbar__title m-topbar__logo">
          Red<b>Stream</b>
        </h1>
      ) : (
        <h1 className="m-topbar__title">{title}</h1>
      )}
      {action}
      <button
        type="button"
        className={'m-icon-btn' + (cast.target ? ' m-accent' : '')}
        aria-label="Auf TV abspielen"
        onClick={() => cast.setSheetOpen(true)}
      >
        <MIcon name={cast.target ? 'castOn' : 'cast'} />
      </button>
    </header>
  )
}

export function SectionTitle({ children, onAll }: { children: ReactNode; onAll?: () => void }) {
  return (
    <h2 className="m-section">
      <span className="m-section__bar" />
      {children}
      {onAll && (
        <button type="button" className="m-section__all" onClick={onAll}>
          Alle ›
        </button>
      )}
    </h2>
  )
}

export function Spinner() {
  return (
    <div className="m-center" role="status" aria-label="Lädt">
      <div className="m-spinner" />
    </div>
  )
}

/** Shimmering placeholder; size it with `className`/`style`. */
export function Skel({ className, style }: { className?: string; style?: CSSProperties }) {
  return <div className={'m-sk ' + (className ?? '')} style={style} aria-hidden="true" />
}

/** Skeleton for a poster grid (catalog, search, list). */
export function GridSkeleton({ cols = 3, rows = 3 }: { cols?: 2 | 3; rows?: number }) {
  return (
    <div className={'m-grid m-grid--' + cols} aria-busy="true" aria-label="Lädt">
      {Array.from({ length: cols * rows }, (_, i) => (
        <div key={i} className="m-card">
          <Skel className="m-sk--poster" />
          <Skel className="m-sk--line" />
        </div>
      ))}
    </div>
  )
}

/** Illustrated empty / error state with an optional primary action. */
export function StateBox({
  icon = 'info',
  tone,
  title,
  text,
  action,
  children,
}: {
  icon?: MIconName
  tone?: 'error'
  title: string
  text?: string
  action?: { label: string; onClick: () => void; icon?: MIconName }
  children?: ReactNode
}) {
  return (
    <div className="m-state" role={tone === 'error' ? 'alert' : undefined}>
      <div className={'m-state__ill' + (tone === 'error' ? ' m-state__ill--err' : '')}>
        <MIcon name={icon} size={40} />
      </div>
      <h3>{title}</h3>
      {text && <p>{text}</p>}
      {children}
      {action && (
        <button type="button" className="m-btn m-btn--primary" onClick={action.onClick}>
          {action.icon && <MIcon name={action.icon} size={20} />}
          {action.label}
        </button>
      )}
    </div>
  )
}

export function ErrorBox({ message, onRetry, title = 'Das hat nicht geklappt' }: { message: string; onRetry?: () => void; title?: string }) {
  return (
    <StateBox
      icon="error"
      tone="error"
      title={title}
      text={message}
      action={onRetry ? { label: 'Erneut versuchen', onClick: onRetry, icon: 'refresh' } : undefined}
    />
  )
}

export function Poster({ title, image, className }: { title: string; image?: string | null; className?: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <div className={'m-poster ' + (className ?? '')}>
      <span className="m-poster__initial">{title.slice(0, 1).toUpperCase()}</span>
      {image && !failed && <img src={image} alt="" loading="lazy" onError={() => setFailed(true)} />}
    </div>
  )
}

export function PosterCard({
  title,
  image,
  onClick,
  sub,
  badge,
}: {
  title: string
  image?: string | null
  onClick: () => void
  sub?: string
  /** Small label on the poster, e.g. "Neu". */
  badge?: string
}) {
  return (
    <button type="button" className="m-card" onClick={onClick}>
      <div className="m-card__art">
        <Poster title={title} image={image} />
        {badge && <span className="m-badge">{badge}</span>}
      </div>
      <span className="m-card__title">{title}</span>
      {sub && <span className="m-card__sub">{sub}</span>}
    </button>
  )
}

export function PosterGrid({
  items,
  cols = 3,
}: {
  items: { title: string; url: string; poster_url?: string | null; genres?: string[] }[]
  cols?: 2 | 3
}) {
  const navigate = useNavigate()
  return (
    <div className={'m-grid m-grid--' + cols}>
      {items.map((it) => (
        <PosterCard key={it.url} title={it.title} image={it.poster_url} onClick={() => openSeries(navigate, it.url, it.title)} />
      ))}
    </div>
  )
}

export function ProgressLine({ fraction, className }: { fraction: number; className?: string }) {
  return (
    <div className={'m-progress ' + (className ?? '')}>
      <div className="m-progress__fill" style={{ width: `${Math.max(0, Math.min(1, fraction)) * 100}%` }} />
    </div>
  )
}

// ── Bottom sheet ────────────────────────────────────────────────────────────

/** Bottom sheet with grabber, dimmed backdrop and Esc/tap-outside to close. */
export function Sheet({
  title,
  label,
  onClose,
  children,
}: {
  title?: string
  label?: string
  onClose: () => void
  children: ReactNode
}) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div className="m-sheet-backdrop" onClick={onClose}>
      <div className="m-sheet" role="dialog" aria-modal="true" aria-label={label ?? title} onClick={(e) => e.stopPropagation()}>
        <div className="m-sheet__handle" />
        {title && <h2 className="m-sheet__title">{title}</h2>}
        {children}
      </div>
    </div>
  )
}

/** A radio row (language, genre, …) — ≥60px. */
export function OptionRow({
  title,
  subtitle,
  selected,
  onClick,
  icon,
}: {
  title: string
  subtitle?: string
  selected: boolean
  onClick: () => void
  icon?: MIconName
}) {
  return (
    <button type="button" role="radio" aria-checked={selected} className={'m-opt' + (selected ? ' on' : '')} onClick={onClick}>
      {icon && (
        <span className="m-opt__ic">
          <MIcon name={icon} size={22} />
        </span>
      )}
      <span className="m-opt__tx">
        <strong>{title}</strong>
        {subtitle && <span>{subtitle}</span>}
      </span>
      <span className="m-radio" aria-hidden="true" />
    </button>
  )
}

// ── Bottom navigation ───────────────────────────────────────────────────────

export type MTab = 'start' | 'entdecken' | 'suche' | 'liste' | 'radar' | 'mehr'

export const M_TABS: { tab: MTab; label: string; icon: MIconName }[] = [
  { tab: 'start', label: 'Start', icon: 'home' },
  { tab: 'entdecken', label: 'Entdecken', icon: 'explore' },
  { tab: 'suche', label: 'Suche', icon: 'search' },
  { tab: 'liste', label: 'Meine Liste', icon: 'bookmark' },
  { tab: 'radar', label: 'Radar', icon: 'calendar' },
  { tab: 'mehr', label: 'Mehr', icon: 'person' },
]

export function TabBar({ active }: { active: MTab | null }) {
  const navigate = useNavigate()
  // Dot on "Meine Liste" while a title on it has new episodes.
  const list = useQuery({ queryKey: ['m-watchlist'], queryFn: getWatchlistEnriched, staleTime: 60_000 })
  const hasNew = (list.data ?? []).some((i) => i.new_content)
  return (
    <nav className="m-tabbar" aria-label="Hauptnavigation">
      {M_TABS.map((t) => (
        <Fragment key={t.tab}>
          {t.tab === 'mehr' && (
            <a className="m-tabbar__item" href="/offline.html">
              <span className="m-tabbar__icon"><MIcon name="download" /></span>
              <span>Downloads</span>
            </a>
          )}
          <button
            type="button"
            className={'m-tabbar__item' + (t.tab === active ? ' active' : '')}
            aria-current={t.tab === active ? 'page' : undefined}
            onClick={() => navigate(t.tab === 'radar' ? '/radar' : t.tab === 'start' ? '/' : `/?tab=${t.tab}`)}
          >
            <span className="m-tabbar__icon">
              <MIcon name={t.icon} />
              {t.tab === 'liste' && hasNew && <span className="m-tabbar__dot" aria-label="Neue Folgen" />}
            </span>
            <span>{t.label}</span>
          </button>
        </Fragment>
      ))}
    </nav>
  )
}

// ── Cast: target sheet + remote bar ─────────────────────────────────────────

/** Safari: AirPlay works from the player (see PlayerScreen). */
const AIRPLAY = typeof window !== 'undefined' && 'WebKitPlaybackTargetAvailabilityEvent' in window

function describe(screen: CastScreen): string {
  const st = screen.state || {}
  let what = '…'
  if (st.series_title) {
    what = st.season != null && st.episode_number != null ? `${st.series_title} · ${epCode(st.season, st.episode_number)}` : st.series_title
  }
  switch (st.status) {
    case 'playing':
      return `Spielt: ${what}`
    case 'paused':
      return `Pausiert: ${what}`
    case 'buffering':
      return `Lädt: ${what}`
    case 'loading':
      return `Wird gestartet: ${what}`
    default:
      return 'Bereit'
  }
}

export function CastSheet() {
  const cast = useCast()
  const close = () => cast.setSheetOpen(false)
  const screens = useQuery({ queryKey: ['m-cast-screens'], queryFn: ({ signal }) => getScreens(signal), refetchInterval: 3000, enabled: cast.sheetOpen })
  if (!cast.sheetOpen) return null
  const mine = getActiveProfileId()
  const list = [...(screens.data ?? [])].sort((a, b) => Number(b.profile_id === mine) - Number(a.profile_id === mine))
  const none = !!screens.data && list.length === 0 && !cast.gcastAvailable
  return (
    <Sheet title="Abspielen auf" onClose={close}>
      <TargetRow
        icon="phone"
        title="Dieses Handy"
        subtitle="Direkt hier abspielen"
        selected={cast.target === null}
        onClick={() => {
          cast.select(null)
          close()
        }}
      />
      {(cast.gcastAvailable || cast.target?.kind === 'gcast') && (
        <TargetRow
          icon="cast"
          title={cast.target?.kind === 'gcast' ? cast.target.name : 'Chromecast / Android TV'}
          subtitle={cast.target?.kind === 'gcast' ? 'Google Cast · verbunden' : 'Google Cast · Gerät in der Nähe wählen'}
          selected={cast.target?.kind === 'gcast'}
          onClick={() => {
            if (cast.target?.kind === 'gcast') close()
            else cast.connectGCast().then(close, () => {})
          }}
        />
      )}
      {AIRPLAY && (
        <TargetRow
          icon="airplay"
          title="Apple TV (AirPlay)"
          subtitle="Folge auf dem iPhone starten und im Player auf AirPlay tippen"
          selected={false}
          onClick={close}
        />
      )}
      {list.map((s) => (
        <TargetRow
          key={s.id}
          icon={s.kind === 'chromecast' ? 'cast' : 'tv'}
          title={s.name + (s.profile_id != null && s.profile_id === mine ? '  · dein Profil' : '')}
          subtitle={(s.kind === 'chromecast' ? 'Chromecast · ' : '') + (s.profile_name ? `Profil ${s.profile_name} · ` : '') + describe(s)}
          selected={cast.target?.kind === 'screen' && cast.target.id === s.id}
          onClick={() => {
            cast.select(s)
            close()
          }}
        />
      ))}
      {screens.isLoading && (
        <p className="m-scanning">
          <span className="m-spinner m-spinner--sm" /> Suche nach Geräten…
        </p>
      )}
      {screens.isError && <p className="m-error-text m-pad">Fernseher konnten nicht geladen werden.</p>}
      {none && (
        <div className="m-cast-empty">
          <div className="m-state__ill">
            <MIcon name="tv" size={36} />
          </div>
          <h3>Kein Fernseher online</h3>
          <ol>
            <li>Öffne RedStream im Browser des Fernsehers.</li>
            <li>
              Schalte dort unter <strong>Einstellungen → Bildschirm</strong> „Als Bildschirm verfügbar“ ein.
            </li>
            <li>Dann erscheint er hier – die Suche läuft automatisch weiter.</li>
          </ol>
          <p className="m-scanning">
            <span className="m-spinner m-spinner--sm" /> Suche läuft…
          </p>
        </div>
      )}
    </Sheet>
  )
}

function TargetRow(props: { icon: MIconName; title: string; subtitle: string; selected: boolean; onClick: () => void }) {
  return (
    <button type="button" className={'m-target' + (props.selected ? ' selected' : '')} aria-pressed={props.selected} onClick={props.onClick}>
      <span className="m-target__ic">
        <MIcon name={props.icon} size={22} />
      </span>
      <span className="m-target__text">
        <strong>{props.title}</strong>
        <span>{props.subtitle}</span>
      </span>
      {props.selected && <MIcon name="checkCircle" className="m-accent" />}
    </button>
  )
}

/**
 * Mini player above the tab bar while a TV is the target: shows what runs
 * there, play/pause inline, and expands into the full remote.
 */
export function RemoteBar() {
  const cast = useCast()
  const [open, setOpen] = useState(false)
  const target = cast.target
  if (!target) return null
  const screen = cast.targetScreen
  const st = screen?.state
  const active = !!st?.status && st.status !== 'idle'
  const playing = st?.status === 'playing' || st?.status === 'buffering'
  const online = !!screen
  let line = 'Bereit – wähle eine Folge'
  if (!screen) line = 'Verbinde…'
  else if (active) line = `${describe(screen)}  ${formatTime(st?.position)} / ${formatTime(st?.duration)}`
  const fraction = active && (st?.duration ?? 0) > 0 ? (st?.position ?? 0) / (st?.duration || 1) : 0
  return (
    <>
      <div className="m-mini" role="group" aria-label={`Fernbedienung ${target.name}`}>
        <button
          type="button"
          className="m-mini__main"
          aria-label="Fernbedienung öffnen"
          onClick={() => (active ? setOpen(true) : cast.setSheetOpen(true))}
        >
          <span className="m-mini__thumb">
            <MIcon name={target.kind === 'gcast' ? 'castOn' : 'tv'} className="m-accent" size={26} />
          </span>
          <span className="m-mini__text">
            <strong>{active && st?.series_title ? st.series_title : target.name}</strong>
            <span>
              <i className={'m-mini__dot' + (online ? ' on' : '')} />
              {line}
            </span>
          </span>
        </button>
        {active && (
          <button type="button" className="m-icon-btn" aria-label={playing ? 'Pause' : 'Abspielen'} onClick={cast.toggle}>
            <MIcon name={playing ? 'pause' : 'play'} size={28} />
          </button>
        )}
        <button type="button" className="m-icon-btn" aria-label="Zielgerät wechseln" onClick={() => cast.setSheetOpen(true)}>
          <MIcon name="cast" />
        </button>
        {fraction > 0 && <ProgressLine fraction={fraction} className="m-mini__progress" />}
      </div>
      {open && active && screen && (
        <Sheet label={`Fernbedienung ${target.name}`} onClose={() => setOpen(false)}>
          <p className={'m-remote__tvn' + (online ? '' : ' off')}>
            <i /> {target.name} · {online ? 'verbunden' : 'offline'}
          </p>
          <div className="m-remote__head">
            <Poster title={st?.series_title || target.name} className="m-poster--wide m-remote__poster" />
            <div>
              <strong>{st?.series_title || target.name}</strong>
              <span>
                {st?.season != null && st.episode_number != null ? epCode(st.season, st.episode_number) + ' · ' : ''}
                {describe(screen).split(':')[0]}
              </span>
            </div>
          </div>
          <ProgressLine fraction={fraction} className="m-remote__bar" />
          <div className="m-remote__times">
            <span>{formatTime(st?.position)}</span>
            <span>{formatTime(st?.duration)}</span>
          </div>
          <div className="m-remote__ctl">
            <button type="button" className="m-icon-btn" aria-label="10 Sek. zurück" onClick={() => cast.seekBy(-10)}>
              <MIcon name="replay10" size={34} />
            </button>
            <button type="button" className="m-icon-btn m-icon-btn--accent" aria-label={playing ? 'Pause' : 'Abspielen'} onClick={cast.toggle}>
              <MIcon name={playing ? 'pause' : 'play'} size={40} />
            </button>
            <button type="button" className="m-icon-btn" aria-label="10 Sek. vor" onClick={() => cast.seekBy(10)}>
              <MIcon name="forward10" size={34} />
            </button>
          </div>
          <div className="m-remote__acts">
            <button
              type="button"
              className="m-btn m-btn--outline"
              onClick={() => {
                cast.stop()
                setOpen(false)
              }}
            >
              <MIcon name="stop" size={20} />
              Stopp
            </button>
            <button
              type="button"
              className="m-btn m-btn--outline"
              onClick={() => {
                cast.resumeHere()
                setOpen(false)
              }}
            >
              <MIcon name="phone" size={20} />
              Auf diesem Handy abspielen
            </button>
          </div>
        </Sheet>
      )}
    </>
  )
}
