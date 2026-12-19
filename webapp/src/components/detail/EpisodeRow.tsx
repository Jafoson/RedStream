import { useEffect, useRef } from 'react'
import type { Episode } from '../../api/series'
import type { ProgressEntry } from '../../api/stream'
import { posterArtStyle } from '../common/PosterCard'
import { useFallbackImage } from '../common/useFallbackImage'
import { Icon } from '../layout/icons'
import { useCellFocus, useFocusEngine } from '../../tv/FocusEngine'

export interface EpisodeRowProps {
  episode: Episode
  progress: ProgressEntry | null
  /** Focus cell: TV lays episodes out as ONE horizontal row (col = index),
   * PC as a vertical list (row = index, col 0). */
  rowIndex: number
  colIndex?: number
  /** 'card' = TV thumbnail card in a horizontal strip, 'row' = PC list row. */
  layout: 'card' | 'row'
  seasonNumber: number
  /** True for the one episode right after a just-finished frontier episode —
   * i.e. "up next" in the Netflix sense, even though it has no progress of
   * its own yet. */
  isNextUp?: boolean
  /** The frontier episode itself (started, not finished) — "Weiter". */
  isResume?: boolean
  // Series' own horizontal/landscape backdrop — falls back to this when the
  // episode has no preview image of its own yet (only generated the first
  // time an episode is actually played, so most downloaded-but-unwatched
  // episodes have none).
  seriesBackdropUrl?: string | null
  onClick: () => void
}

export function EpisodeRow({
  episode,
  progress,
  rowIndex,
  colIndex = 0,
  layout,
  seasonNumber,
  isNextUp,
  isResume,
  seriesBackdropUrl,
  onClick,
}: EpisodeRowProps) {
  const { isFocused, onHover } = useCellFocus(rowIndex, colIndex)
  const { focus } = useFocusEngine()
  const ref = useRef<HTMLDivElement>(null)
  const ratio = progress && progress.duration_seconds > 0 ? progress.position_seconds / progress.duration_seconds : 0
  const watched = !!progress?.completed
  const inProgress = ratio > 0 && !watched
  const title = episode.title_de || episode.title_en || `Episode ${episode.episode_number}`
  const { src: imgSrc, onError } = useFallbackImage([episode.preview_url, seriesBackdropUrl])
  const showNext = isNextUp || (isResume && !watched)

  // Horizontal strip: keep the D-pad-focused card centred (keyboard only —
  // a mouse hover must never make the strip jump).
  useEffect(() => {
    if (layout !== 'card' || !isFocused || focus.origin !== 'keyboard') return
    ref.current?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFocused, layout])

  const status = watched
    ? { cls: 'seen', text: 'Gesehen', icon: 'check' }
    : showNext || inProgress
      ? { cls: 'run', text: 'Weiterschauen', icon: null }
      : episode.downloaded
        ? { cls: 'ok', text: 'Auf Platte', icon: 'download' }
        : null

  const thumb = (
    <div className="ep-thumb">
      {imgSrc ? (
        <img className="poster-art poster-art--img" src={imgSrc} alt="" loading="lazy" onError={onError} />
      ) : (
        <div className="poster-art" style={posterArtStyle(title)} />
      )}
      <div className="poster-grain" />
      <div className="ep-num">{layout === 'card' ? `E${episode.episode_number}` : `F${episode.episode_number}`}</div>
      {watched && (
        <span className="ep-done" aria-label="Gesehen">
          <Icon name="check" w={20} />
        </span>
      )}
      {showNext && layout === 'card' && <span className="ep-next-badge ep-next-badge--thumb">Weiter</span>}
      <span className="ep-hoverplay" aria-hidden>
        <Icon name="play" w={20} />
      </span>
      {inProgress && (
        <div className="ep-progress">
          <i style={{ width: `${Math.min(100, ratio * 100)}%` }} />
        </div>
      )}
    </div>
  )

  const classes =
    'eprow eprow--' +
    layout +
    (isFocused ? ' is-foc' : '') +
    (isNextUp || isResume ? ' eprow--next' : '') +
    (watched ? ' eprow--seen' : '')

  if (layout === 'card') {
    return (
      <div
        ref={ref}
        className={classes}
        tabIndex={-1}
        role="button"
        aria-label={`Folge ${episode.episode_number}: ${title}${watched ? ', gesehen' : ''}`}
        onMouseEnter={onHover}
        onClick={onClick}
      >
        {thumb}
        <div className="ep-title">{title}</div>
        <div className="ep-sub">
          Staffel {seasonNumber} · Folge {episode.episode_number}
        </div>
      </div>
    )
  }

  return (
    <div
      ref={ref}
      className={classes + ' row-anchor'}
      data-row={rowIndex}
      tabIndex={-1}
      role="button"
      aria-label={`Folge ${episode.episode_number}: ${title}${watched ? ', gesehen' : ''}`}
      onMouseEnter={onHover}
      onClick={onClick}
    >
      <div className="ep-no">{episode.episode_number}</div>
      {thumb}
      <div className="ep-body">
        <div className="ep-title">
          {title}
          {isNextUp && <span className="ep-next-badge">Weiter</span>}
        </div>
        <div className="ep-desc">
          {episode.absolute_episode_number != null && `Gesamt-Folge ${episode.absolute_episode_number} · `}
          {episode.available_languages.length > 0 ? episode.available_languages.join(' · ') : 'Staffel ' + seasonNumber}
        </div>
      </div>
      {status && (
        <span className={'ep-status ep-status--' + status.cls}>
          {status.icon && <Icon name={status.icon} w={13} />}
          {status.text}
        </span>
      )}
      <div className="ep-play">
        <Icon name={watched ? 'check' : 'play'} w={18} />
      </div>
    </div>
  )
}
