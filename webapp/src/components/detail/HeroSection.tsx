import type { SeriesDetail } from '../../api/series'
import { Icon } from '../layout/icons'
import { useCellFocus } from '../../tv/FocusEngine'
import './HeroSection.css'

export interface HeroSectionProps {
  detail: SeriesDetail
  onBack: () => void
  playLabel: string
  onPlay: () => void
  onRestart: () => void
  inWatchlist: boolean
  onToggleWatchlist: () => void
  /** Readable language label for the language button ("Deutsch", …) or null. */
  languageText: string | null
  onOpenLanguage: () => void
  autosyncEnabled: boolean
  onToggleAutosync: () => void
  /** "Anime · Serie" style eyebrow above the title. */
  kicker?: string
  /** Extra meta entries after the release year, e.g. "1 Staffel · 28 Folgen". */
  metaExtras?: string[]
}

function ActionButton({
  col,
  className,
  onClick,
  children,
  label,
}: {
  col: number
  className: string
  onClick: () => void
  children: React.ReactNode
  label?: string
}) {
  const { isFocused, onHover } = useCellFocus(0, col)
  return (
    <button
      type="button"
      className={className + (isFocused ? ' is-foc' : '')}
      aria-label={label}
      onMouseEnter={onHover}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

export function HeroSection({
  detail,
  onBack,
  playLabel,
  onPlay,
  onRestart,
  inWatchlist,
  onToggleWatchlist,
  languageText,
  onOpenLanguage,
  autosyncEnabled,
  onToggleAutosync,
  kicker,
  metaExtras = [],
}: HeroSectionProps) {
  const bg = detail.backdrop_url || detail.poster_url
  const meta = [detail.release_year, ...metaExtras].filter(Boolean)
  return (
    <div className="detail-hero row-anchor" data-row="0">
      {/* Quoted: proxied cover/backdrop URLs can carry literal parentheses
          (encodeURIComponent leaves "(" ")" unescaped), which break an
          unquoted CSS url() token — see PlayerControls.tsx's thumbnail-sprite
          fix for the same class of bug. */}
      {bg && <div className="detail-bg" style={{ backgroundImage: `url("${bg}")` }} />}
      <div className="poster-grain" />
      <div className="detail-shade" />
      <ActionButton col={0} className="back-btn" onClick={onBack}>
        <Icon name="back" w={18} />
        Zurück
      </ActionButton>
      <div className="detail-content">
        {detail.poster_url && (
          <div className="detail-poster">
            <img src={detail.poster_url} alt="" />
          </div>
        )}
        <div className="detail-inner">
          {kicker && <div className="detail-kick">{kicker}</div>}
          <h1 className="detail-title">{detail.title}</h1>
          <div className="detail-meta">
            {meta.map((m, i) => (
              <span key={m + i} className="detail-meta__item">
                {i > 0 && <span className="chip-dot" />}
                {m}
              </span>
            ))}
          </div>
          {detail.genres.length > 0 && (
            <div className="detail-genres">
              {detail.genres.map((g) => (
                <span key={g} className="genre-tag">
                  {g}
                </span>
              ))}
            </div>
          )}
          {detail.description && <p className="detail-desc">{detail.description}</p>}
          <div className="detail-actions">
            <ActionButton col={1} className="btn btn-primary" onClick={onPlay}>
              <Icon name="play" w={20} />
              {playLabel}
              <kbd className="kbd-hint">Enter</kbd>
            </ActionButton>
            <ActionButton col={2} className="btn btn-ghost" onClick={onRestart}>
              <Icon name="skipnext" w={20} />
              Von vorne
            </ActionButton>
            <ActionButton col={3} className={'btn btn-ghost' + (inWatchlist ? ' on' : '')} onClick={onToggleWatchlist}>
              <Icon name={inWatchlist ? 'check' : 'heart'} w={20} />
              {inWatchlist ? 'Auf der Liste' : 'Meine Liste'}
              <kbd className="kbd-hint">L</kbd>
            </ActionButton>
            <ActionButton
              col={4}
              className="btn btn-ghost"
              onClick={onOpenLanguage}
              label={`Sprache für diese Serie: ${languageText ?? 'automatisch'}`}
            >
              <Icon name="cc" w={20} />
              {languageText ?? 'Sprache'}
            </ActionButton>
            <ActionButton col={5} className={'btn btn-ghost' + (autosyncEnabled ? ' on' : '')} onClick={onToggleAutosync}>
              <Icon name={autosyncEnabled ? 'check' : 'download'} w={20} />
              {autosyncEnabled ? 'Auto-Sync an' : 'Auto-Sync'}
            </ActionButton>
          </div>
        </div>
      </div>
    </div>
  )
}
