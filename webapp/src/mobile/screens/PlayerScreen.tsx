// Phone player: same behaviour as the native apps' players — downloaded
// episodes from the server's disk, everything else via the direct-stream
// relay; resume, progress every 10 s, next episode at the end, language
// menu, and "Auf TV" hands the episode over at the current position.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { HlsPlayer } from '../../components/player/HlsPlayer'
import { getProviders, setSeriesLanguage } from '../../api/series'
import { getEpisodeProgress, getSkipTimes, saveProgress } from '../../api/stream'
import { useQuery } from '@tanstack/react-query'
import { useCast } from '../CastContext'
import { OptionRow, Sheet, StateBox } from '../components'
import { epCode, formatTime, languageLabel, sortLanguages } from '../format'
import { MIcon } from '../icons'
import type { PlayItem } from '../types'
import { resolveStream, type ResolvedStream } from '../resolve'

const RESUME_MIN_SECONDS = 30
// Same as the TV/desktop player (PlayerControls): the "Nächste Folge" card
// shows once 40 s are left and jumps after a 10 s countdown.
const AUTO_ADVANCE_THRESHOLD_S = 40
const AUTO_ADVANCE_COUNTDOWN_S = 10
// Safari plays HLS itself — used there instead of hls.js because only
// native playback can go to an Apple TV (AirPlay).
const NATIVE_HLS =
  typeof window !== 'undefined' &&
  'WebKitPlaybackTargetAvailabilityEvent' in window &&
  document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== ''
const COMPLETED_RATIO = 0.9

export function PlayerScreen() {
  const location = useLocation()
  const navigate = useNavigate()
  const cast = useCast()
  const initial = location.state as PlayItem | null
  const [item, setItem] = useState<PlayItem | null>(initial)
  const [load, setLoad] = useState({ key: 0, startAt: (initial?.startAt ?? null) as number | null, allowDownloaded: true })
  const [resolved, setResolved] = useState<ResolvedStream | null>(null)
  const resolvedRef = useRef(resolved)
  resolvedRef.current = resolved
  const [error, setError] = useState<string | null>(null)
  const [languages, setLanguages] = useState<string[]>([])
  const [controls, setControls] = useState(true)
  const [langSheet, setLangSheet] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState({ current: 0, duration: 0 })
  const [scrub, setScrub] = useState<number | null>(null)
  const [airplay, setAirplay] = useState(false)
  // Auto-advance: armed once per episode; null countdown = not counting.
  const [nextCard, setNextCard] = useState(false)
  const [countdown, setCountdown] = useState<number | null>(null)
  const nextCancelledRef = useRef(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const itemRef = useRef(item)
  itemRef.current = item
  const resumeRef = useRef<number | null>(null)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const skipQ = useQuery({
    queryKey: ['m-skip', item?.seriesTitle, item?.episodeNumber],
    queryFn: () => getSkipTimes(item!.seriesTitle, item!.episodeNumber),
    enabled: !!item?.seriesTitle,
    staleTime: 10 * 60_000,
    retry: false,
  })

  const close = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    if (window.history.state?.idx > 0) navigate(-1)
    else navigate('/', { replace: true })
  }, [navigate])

  const save = useCallback((completed = false) => {
    const v = videoRef.current
    const it = itemRef.current
    if (!v || !it || !v.duration || !Number.isFinite(v.duration)) return
    const done = completed || v.currentTime / v.duration >= COMPLETED_RATIO
    saveProgress({
      episode_url: it.episodeUrl,
      series_title: it.seriesTitle,
      series_url: it.seriesUrl,
      season: it.season,
      episode_number: it.episodeNumber,
      episode_title: it.episodeTitle,
      position_seconds: v.currentTime,
      duration_seconds: v.duration,
      completed: done,
    }).catch(() => {})
  }, [])

  /** Finish this episode and start the next one (end, countdown or button). */
  const goNext = useCallback(() => {
    const next = resolvedRef.current?.next
    if (!next) return
    save(true)
    setNextCard(false)
    setCountdown(null)
    nextCancelledRef.current = false
    setItem(next)
    setLoad((l) => ({ key: l.key + 1, startAt: null, allowDownloaded: true }))
  }, [save])

  // Resolve + start the current item.
  useEffect(() => {
    if (!item) return
    let cancelled = false
    setResolved(null)
    setError(null)
    ;(async () => {
      try {
        const r = await resolveStream(item, { allowDownloaded: load.allowDownloaded, loginFree: NATIVE_HLS })
        if (cancelled) return
        let resume = load.startAt
        if (resume === null) {
          const p = await getEpisodeProgress(item.episodeUrl).catch(() => null)
          if (p && !p.completed && p.position_seconds > RESUME_MIN_SECONDS && p.position_seconds < p.duration_seconds - 10) {
            resume = p.position_seconds
          }
        }
        resumeRef.current = resume
        if (!cancelled) setResolved(r)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Folge konnte nicht geladen werden')
      }
      const langs = await getProviders(item.episodeUrl).catch(() => null)
      if (!cancelled && langs) setLanguages(sortLanguages(Object.keys(langs)))
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load.key])

  // Progress every 10 s while playing, and when leaving.
  useEffect(() => {
    const timer = setInterval(() => {
      if (videoRef.current && !videoRef.current.paused) save()
    }, 10_000)
    return () => {
      clearInterval(timer)
      save()
    }
  }, [save])

  const scheduleHide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) setControls(false)
    }, 4000)
  }, [])

  useEffect(() => {
    if (!resolved) return
    const v = videoRef.current
    if (!v) return
    const onTime = () => setTime({ current: v.currentTime, duration: Number.isFinite(v.duration) ? v.duration : 0 })
    const onPlay = () => {
      setPlaying(true)
      scheduleHide()
    }
    const onPause = () => {
      setPlaying(false)
      setControls(true)
      save()
    }
    const onMeta = () => {
      if (resumeRef.current) v.currentTime = resumeRef.current
      resumeRef.current = null
      v.play().catch(() => setPlaying(false))
    }
    const onEnded = () => goNext()
    v.addEventListener('timeupdate', onTime)
    v.addEventListener('durationchange', onTime)
    v.addEventListener('play', onPlay)
    v.addEventListener('pause', onPause)
    v.addEventListener('loadedmetadata', onMeta)
    v.addEventListener('ended', onEnded)
    return () => {
      v.removeEventListener('timeupdate', onTime)
      v.removeEventListener('durationchange', onTime)
      v.removeEventListener('play', onPlay)
      v.removeEventListener('pause', onPause)
      v.removeEventListener('loadedmetadata', onMeta)
      v.removeEventListener('ended', onEnded)
    }
  }, [resolved, save, scheduleHide, goNext])

  // Arm the "Nächste Folge" card + countdown near the end (reset when
  // seeking back out of the window).
  const remaining = time.duration > 0 ? time.duration - time.current : Infinity
  const inWindow = !!resolved?.next && !error && remaining <= AUTO_ADVANCE_THRESHOLD_S
  useEffect(() => {
    if (inWindow && !nextCard) {
      setNextCard(true)
      if (!nextCancelledRef.current) setCountdown(AUTO_ADVANCE_COUNTDOWN_S)
    } else if (!inWindow && nextCard) {
      setNextCard(false)
      setCountdown(null)
      nextCancelledRef.current = false
    }
  }, [inWindow, nextCard])

  useEffect(() => {
    if (countdown === null || !playing || scrub !== null) return
    if (countdown <= 0) {
      goNext()
      return
    }
    const t = setTimeout(() => setCountdown((c) => (c !== null ? c - 1 : null)), 1000)
    return () => clearTimeout(t)
  }, [countdown, goNext, playing, scrub])

  // AirPlay (Safari): offer the button while an Apple TV is reachable.
  useEffect(() => {
    const v = videoRef.current
    if (!v || !NATIVE_HLS) return
    const onAvail = (e: Event) => setAirplay((e as Event & { availability?: string }).availability === 'available')
    v.addEventListener('webkitplaybacktargetavailabilitychanged', onAvail)
    return () => v.removeEventListener('webkitplaybacktargetavailabilitychanged', onAvail)
  }, [resolved])

  if (!item) {
    return (
      <div className="m-player">
        <StateBox
          icon="info"
          title="Keine Folge ausgewählt"
          action={{ label: 'Zur Startseite', onClick: () => navigate('/', { replace: true }) }}
        />
      </div>
    )
  }

  const toggleControls = () => {
    setControls((v) => !v)
    scheduleHide()
  }
  const togglePlay = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) v.play().catch(() => {})
    else v.pause()
  }
  const skip = (delta: number) => {
    const v = videoRef.current
    if (v && v.duration) v.currentTime = Math.max(0, Math.min(v.duration - 1, v.currentTime + delta))
    scheduleHide()
  }
  const switchLanguage = (lang: string) => {
    setLangSheet(false)
    if (lang === item.language) return
    save()
    const position = videoRef.current?.currentTime ?? null
    // A file on disk might be in the old language.
    setItem({ ...item, language: lang, provider: undefined, folder: null })
    setSeriesLanguage(item.seriesUrl, lang).catch(() => {})
    setLoad((l) => ({ key: l.key + 1, startAt: position, allowDownloaded: false }))
  }
  const toTv = async () => {
    if (!cast.target) {
      cast.setSheetOpen(true)
      return
    }
    const video = videoRef.current
    const wasPlaying = video && !video.paused
    const position = video?.currentTime
    video?.pause()
    try {
      await cast.play({ ...item, startAt: position })
      close()
    } catch {
      if (wasPlaying) await video?.play().catch(() => {})
    }
  }
  const fullscreen = () => {
    const v = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null
    if (document.fullscreenElement) {
      void document.exitFullscreen()
      return
    }
    // Keep language and cast sheets inside the fullscreen element.
    const stage = stageRef.current?.closest<HTMLElement>('.m-app')
    if (stage?.requestFullscreen) {
      stage
        .requestFullscreen()
        .then(() => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> })?.lock?.('landscape').catch(() => {}))
        .catch(() => v?.webkitEnterFullscreen?.())
    } else {
      // iPhone Safari: only the video element itself can go full screen.
      v?.webkitEnterFullscreen?.()
    }
  }
  const showAirplay = () =>
    (videoRef.current as (HTMLVideoElement & { webkitShowPlaybackTargetPicker?: () => void }) | null)?.webkitShowPlaybackTargetPicker?.()

  useEffect(() => {
    return () => {
      if (document.fullscreenElement?.classList.contains('m-app')) void document.exitFullscreen()
    }
  }, [])

  const shown = controls || !resolved || !!error
  const current = scrub ?? time.current
  const next = resolved?.next
  const op = skipQ.data?.op
  const canSkipIntro = !!op && !!resolved && !error && time.current >= op.start - 1 && time.current < op.end - 1
  const epLine = epCode(item.season, item.episodeNumber) + (item.episodeTitle ? ` · ${item.episodeTitle}` : '')

  const nextCardControls = (
    <>
      {countdown !== null && (
        <button
          type="button"
          className="m-btn m-btn--ghost"
          onClick={() => {
            nextCancelledRef.current = true
            setCountdown(null)
          }}
        >
          Abbrechen
        </button>
      )}
      <button type="button" className="m-btn m-btn--primary" onClick={goNext}>
        <MIcon name="play" size={20} />
        Jetzt ansehen
      </button>
    </>
  )

  return (
    <div className="m-player">
      <div className="m-stage" ref={stageRef}>
        {resolved && (
          <HlsPlayer
            key={resolved.url}
            ref={videoRef}
            src={resolved.url}
            kind={resolved.kind}
            native={NATIVE_HLS}
            onFatalError={(reason) => setError(`Wiedergabe fehlgeschlagen: ${reason}`)}
          />
        )}
        <div className={'m-player__tap' + (shown ? ' shown' : '')} onClick={toggleControls} />

        {!resolved && !error && (
          <div className="m-vstate" role="status">
            <div className="m-spinner" />
            <strong>Stream wird vorbereitet…</strong>
            <span>RedStream sucht eine Quelle und wechselt bei Problemen automatisch den Anbieter.</span>
          </div>
        )}
        {error && (
          <div className="m-vstate" role="alert">
            <MIcon name="error" size={32} className="m-err-ic" />
            <strong>Wiedergabe nicht möglich</strong>
            <span>{error}</span>
            <div className="m-vstate__acts">
              <button type="button" className="m-btn m-btn--primary m-btn--block" onClick={() => setLoad((l) => ({ ...l, key: l.key + 1 }))}>
                <MIcon name="refresh" size={20} />
                Erneut versuchen
              </button>
              <button type="button" className="m-btn m-btn--glass m-btn--block" onClick={close}>
                Schließen
              </button>
            </div>
          </div>
        )}

        {canSkipIntro && op && (
          <button
            type="button"
            className="m-skip"
            onClick={() => {
              if (videoRef.current) videoRef.current.currentTime = op.end
            }}
          >
            Intro überspringen
            <MIcon name="skipNext" size={18} />
          </button>
        )}

        {nextCard && next && !error && (
          <div className="m-nextcard">
            <div className="m-nextcard__text">
              <span className="m-dim">Nächste Folge{countdown !== null ? ` in ${countdown} s` : ''}</span>
              <strong>
                {epCode(next.season, next.episodeNumber)}
                {next.episodeTitle ? ` · ${next.episodeTitle}` : ''}
              </strong>
            </div>
            {nextCardControls}
          </div>
        )}

        {shown && (
          <>
            <div className="m-player__top">
              <button type="button" className="m-icon-btn" aria-label="Zurück" onClick={close}>
                <MIcon name="back" />
              </button>
              <div className="m-player__title">
                <strong>{item.seriesTitle}</strong>
                <span>{epLine}</span>
              </div>
              {/* The info panel below the video is hidden in landscape / fullscreen — these stand in for it there. */}
              {languages.length > 0 && (
                <button type="button" className="m-icon-btn m-land-only" aria-label="Sprache" onClick={() => setLangSheet(true)}>
                  <MIcon name="translate" />
                </button>
              )}
              <button type="button" className="m-icon-btn m-land-only" aria-label={cast.target ? `Auf ${cast.target.name} abspielen` : 'Auf TV abspielen'} onClick={toTv}>
                <MIcon name="tv" />
              </button>
            </div>

            {resolved && !error && (
              <div className="m-player__middle">
                <button type="button" className="m-icon-btn m-icon-btn--big" aria-label="10 Sek. zurück" onClick={() => skip(-10)}>
                  <MIcon name="replay10" size={36} />
                </button>
                <button type="button" className="m-player__play" aria-label={playing ? 'Pause' : 'Abspielen'} onClick={togglePlay}>
                  <MIcon name={playing ? 'pause' : 'play'} size={32} />
                </button>
                <button type="button" className="m-icon-btn m-icon-btn--big" aria-label="10 Sek. vor" onClick={() => skip(10)}>
                  <MIcon name="forward10" size={36} />
                </button>
              </div>
            )}

            {resolved && !error && (
              <div className="m-player__bottom">
                <input
                  type="range"
                  className="m-player__seek"
                  aria-label="Position"
                  min={0}
                  max={Math.max(time.duration, 1)}
                  step={1}
                  value={current}
                  style={{ ['--fill' as string]: `${time.duration ? (current / time.duration) * 100 : 0}%` }}
                  onChange={(e) => {
                    setScrub(Number(e.target.value))
                    if (hideTimer.current) clearTimeout(hideTimer.current)
                  }}
                  onPointerCancel={() => {
                    setScrub(null)
                    scheduleHide()
                  }}
                  onPointerUp={() => {
                    if (scrub !== null && videoRef.current) videoRef.current.currentTime = scrub
                    setScrub(null)
                    scheduleHide()
                  }}
                  onKeyUp={() => {
                    if (scrub !== null && videoRef.current) videoRef.current.currentTime = scrub
                    setScrub(null)
                  }}
                />
                <div className="m-player__times">
                  <span>
                    {formatTime(current)} <span className="m-dim">· {formatTime(time.duration)}</span>
                  </span>
                  <button type="button" className="m-icon-btn" aria-label="Vollbild" onClick={fullscreen}>
                    <MIcon name="fullscreen" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div className="m-pinfo">
        <h1>{item.seriesTitle}</h1>
        <p>{epLine}</p>

        <div className="m-pact">
          {languages.length > 0 && (
            <button type="button" onClick={() => setLangSheet(true)}>
              <MIcon name="translate" size={24} />
              <span>{item.language ? languageLabel(item.language).split(' · ')[0] : 'Sprache'}</span>
            </button>
          )}
          <button type="button" className={cast.target ? 'on' : ''} onClick={toTv}>
            <MIcon name={cast.target ? 'castOn' : 'tv'} size={24} />
            <span>{cast.target ? cast.target.name : 'Auf TV'}</span>
          </button>
          {airplay && (
            <button type="button" onClick={showAirplay}>
              <MIcon name="airplay" size={24} />
              <span>AirPlay</span>
            </button>
          )}
        </div>

        {next && (
          <div className="m-next">
            <span className="m-next__ic">
              <MIcon name="skipNext" size={26} />
            </span>
            <div className="m-next__tx">
              <small>Nächste Folge{countdown !== null ? ` in ${countdown} s` : ''}</small>
              <strong>{epCode(next.season, next.episodeNumber)}</strong>
              {next.episodeTitle && <span>{next.episodeTitle}</span>}
            </div>
            {nextCard ? (
              <div className="m-next__acts">{nextCardControls}</div>
            ) : (
              <button type="button" className="m-icon-btn" aria-label="Nächste Folge jetzt ansehen" onClick={goNext}>
                <MIcon name="play" />
              </button>
            )}
          </div>
        )}
      </div>

      {langSheet && (
        <Sheet title="Sprache" onClose={() => setLangSheet(false)}>
          <div role="radiogroup" aria-label="Sprache">
            {languages.map((l) => (
              <OptionRow key={l} title={languageLabel(l)} selected={l === item.language} onClick={() => switchLanguage(l)} />
            ))}
          </div>
        </Sheet>
      )}
    </div>
  )
}
