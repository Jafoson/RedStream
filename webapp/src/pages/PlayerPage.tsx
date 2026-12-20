import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { createPortal } from 'react-dom'
import { Glyph } from '../components/player/playerGlyphs'
import { useFormFactor } from '../styles/useFormFactor'
import { getEpisodes, getSeasons } from '../api/series'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { HlsPlayer } from '../components/player/HlsPlayer'
import { PlayerControls } from '../components/player/PlayerControls'
import {
  getEpisodeProgress,
  getSkipTimes,
  getThumbnails,
  saveProgress,
  streamFileFromUrl,
  getStreamUrl,
  type ProgressEntry,
  type SkipTimes,
  type ThumbnailMeta,
} from '../api/stream'
import { enqueueDownload } from '../api/queue'
import { getProviders, setSeriesLanguage } from '../api/series'
import { clearNowPlaying, setNowPlaying, type NowPlaying } from '../cast/playback'
import { findDownloadedFolder, getLibrary } from '../api/library'
import { authHeaders } from '../api/client'
import { AUTO_ADVANCE_THRESHOLD_S, sortLanguages } from '../components/player/PlayerControls'
import { claimNavigation, releaseNavigation } from '../navigation/navigationGuard'
import type { DownloadPlayState, PlayerState } from '../navigation/playerState'
import './PlayerPage.css'

const PROGRESS_SAVE_INTERVAL_MS = 10000
const COMPLETED_THRESHOLD = 0.9
const RESUME_MIN_SECONDS = 30

export function PlayerPage() {
  const form = useFormFactor()
  const { state } = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const s = state as PlayerState | null

  const videoRef = useRef<HTMLVideoElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [needsPlay, setNeedsPlay] = useState(false)
  const [failed, setFailed] = useState(false)
  const [streamUrl, setStreamUrl] = useState<string | null>(null)
  const [skipTimes, setSkipTimes] = useState<SkipTimes | null>(null)
  const [thumbnails, setThumbnails] = useState<ThumbnailMeta | null>(null)
  // Languages this episode exists in -> their providers (from /api/providers).
  const [languageProviders, setLanguageProviders] = useState<Record<string, string[]>>({})
  const resumeAppliedRef = useRef(false)
  const resumePositionRef = useRef(0)
  const lastKnownRef = useRef({ time: 0, duration: 0 })
  const nextSegmentPrefetchedRef = useRef(false)
  const nextEpisodeAdvancedRef = useRef(false)
  const streamFallbackRef = useRef(false)

  useEffect(() => {
    if (!s) return
    let cancelled = false
    // This effect re-runs per episode (deps below), but PlayerPage itself
    // stays mounted across an in-place episode change (same /watch route,
    // just new location.state) — without resetting these, a ref left over
    // from the *previous* episode would silently make this one skip its own
    // resume-position/next-segment-prefetch behavior.
    setFailed(false)
    setNeedsPlay(false)
    resumePositionRef.current = s.startAt ?? 0
    setSkipTimes(null)
    setThumbnails(null)
    resumeAppliedRef.current = false
    streamFallbackRef.current = false
    nextSegmentPrefetchedRef.current = false
    nextEpisodeAdvancedRef.current = false

    // DownloadPlayPage already fetches (and has to, to verify the file
    // actually exists) this exact URL for the already-downloaded fast path
    // — reuse it instead of fetching the identical URL again here, cutting a
    // real backend round-trip out of the most common click in the app.
    // Falls back to fetching it directly for entry points that don't have
    // it (shouldn't normally happen once the library fast path is taken).
    if (s.streamUrl) {
      setStreamUrl(s.streamUrl)
    } else {
      setStreamUrl(null)
      getStreamUrl({ folder: s.folder, season: s.season, episode: s.episodeNumber, customPathId: s.customPathId }).then(
        (url) => {
          if (!cancelled) setStreamUrl(url)
        },
        () => { if (!cancelled) setFailed(true) },
      )
    }

    setLanguageProviders({})
    getProviders(s.episodeUrl)
      .then((p) => !cancelled && setLanguageProviders(p))
      .catch(() => {})

    getSkipTimes(s.seriesTitle, s.episodeNumber)
      .then((t) => !cancelled && setSkipTimes(t))
      .catch(() => {})

    getEpisodeProgress(s.episodeUrl)
      .then((p) => {
        if (!cancelled && s.startAt == null && p && !p.completed && p.position_seconds > RESUME_MIN_SECONDS) {
          resumePositionRef.current = p.position_seconds
        }
      })
      .catch(() => {})

    // Prefetch the next episode as soon as this one starts, matching Flutter.
    // Not while direct streaming: the next episode will be streamed the same
    // way, so downloading it in the background would only cost disk space.
    if (s.nextEpisode && !s.live) {
      enqueueDownload({
        title: s.seriesTitle,
        series_url: s.seriesUrl,
        episodes: [s.nextEpisode.episodeUrl],
        language: s.language,
        provider: s.provider,
        custom_path_id: s.customPathId ?? undefined,
        priority: 1,
      }).catch(() => {})
    }

    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.folder, s?.season, s?.episodeNumber, s?.episodeUrl, s?.streamUrl, s?.language, s?.startAt])

  // Tell the cast heartbeat (cast/CastReceiver.tsx) what's playing here.
  useEffect(() => {
    if (!s) return
    const info: NowPlaying = {
      episodeUrl: s.episodeUrl,
      seriesTitle: s.seriesTitle,
      seriesUrl: s.seriesUrl,
      season: s.season,
      episodeNumber: s.episodeNumber,
      episodeTitle: s.episodeTitle,
      language: s.language,
    }
    setNowPlaying(info, videoRef.current)
    return () => clearNowPlaying(info)
  }, [s])

  useEffect(() => {
    if (!streamUrl || !s) return
    const filepath = streamFileFromUrl(streamUrl)
    if (!filepath) return
    getThumbnails(filepath)
      .then((meta) => setThumbnails(meta))
      .catch(() => {})
  }, [streamUrl, s])

  // Once within AUTO_ADVANCE_THRESHOLD_S of the end (same window the "next
  // episode" card uses), silently warm the browser's HTTP cache with the
  // next episode's manifest + first segment — this is separate from the
  // priority-1 *download* enqueued above, which gets the file onto disk but
  // says nothing about it being fetched over HTTP yet. By the time
  // auto-advance actually swaps episodes, the new player's very first
  // requests are cache hits instead of a cold network round-trip, so
  // playback continues instead of visibly reloading.
  useEffect(() => {
    if (!s?.nextEpisode) return
    const video = videoRef.current
    if (!video) return
    const next = s.nextEpisode

    async function prefetchNextSegment() {
      const v = videoRef.current
      if (!v || !v.duration || nextSegmentPrefetchedRef.current) return
      if (v.duration - v.currentTime > AUTO_ADVANCE_THRESHOLD_S) return
      nextSegmentPrefetchedRef.current = true
      try {
        const library = await getLibrary()
        const folder = findDownloadedFolder(library, s!.seriesTitle, next.season, next.episodeNumber)
        if (!folder) return // not downloaded yet — nothing to warm
        const nextStreamUrl = await getStreamUrl({
          folder,
          season: next.season,
          episode: next.episodeNumber,
          customPathId: s!.customPathId,
        })
        const manifestRes = await fetch(nextStreamUrl, { headers: authHeaders() })
        const manifestText = await manifestRes.text()
        const firstSegment = manifestText
          .split('\n')
          .map((line) => line.trim())
          .find((line) => line && !line.startsWith('#'))
        if (firstSegment) {
          const segmentUrl = new URL(firstSegment, new URL(nextStreamUrl, window.location.origin)).toString()
          fetch(segmentUrl, { headers: authHeaders() }).catch(() => {})
        }
      } catch {
        // best-effort — auto-advance still works fine on a cold cache, just
        // like before this existed
      }
    }

    video.addEventListener('timeupdate', prefetchNextSegment)
    return () => video.removeEventListener('timeupdate', prefetchNextSegment)
  }, [s, videoRef])

  function handleLoadedMetadata() {
    const video = videoRef.current
    if (!video || resumeAppliedRef.current) return
    const resume = resumePositionRef.current
    if (resume > 0 && resume < video.duration - 5) {
      video.currentTime = resume
    }
    resumeAppliedRef.current = true
    // TV browsers may ignore the autoplay attribute after a source change.
    if (video.paused) {
      void video.play()?.catch(error => {
        if (error.name === 'NotAllowedError' && video.paused) setNeedsPlay(true)
      })
    }
  }

  useEffect(() => {
    if (!s) return
    const video = videoRef.current
    let lastSaved = 0

    function persist(completed = false) {
      const { time, duration } = lastKnownRef.current
      // Nothing real to save yet (metadata hasn't loaded) — most notably true
      // for this effect's own early cleanup, which fires the moment
      // `streamUrl` first resolves from null to a real value, well before
      // any playback has happened.
      if (!s || duration <= 0) return
      const isCompleted = completed || time / duration >= COMPLETED_THRESHOLD
      const filepath = streamUrl ? streamFileFromUrl(streamUrl) : null
      saveProgress({
        episode_url: s.episodeUrl,
        series_title: s.seriesTitle,
        series_url: s.seriesUrl,
        season: s.season,
        episode_number: s.episodeNumber,
        episode_title: s.episodeTitle,
        position_seconds: time,
        duration_seconds: duration,
        completed: isCompleted,
        stream_file: filepath,
      }).catch(() => {})

      // Skipped once nextEpisodeAdvancedRef is set (by maybeAdvanceFrontier,
      // below — normally already fired well before this call, see there for
      // why) so this can't stomp the advanced cache entry back to the
      // finished episode's data on a later periodic persist() call (e.g. the
      // video keeps running into the auto-advance countdown after
      // completion).
      if (!nextEpisodeAdvancedRef.current) {
        queryClient.setQueryData<ProgressEntry[]>(['progress', 'continue'], (old) =>
          old?.map((item) =>
            item.episode_url === s.episodeUrl
              ? { ...item, position_seconds: time, duration_seconds: duration, completed: isCompleted }
              : item,
          ),
        )
      }
    }

    // Advances the continue-watching *frontier itself* in the database the
    // moment this episode crosses 90%, instead of leaving it pointing at the
    // finished episode and resolving "what's next" later, reactively, on
    // whatever page next reads it. Called from trackTime() below — i.e. on
    // EVERY 'timeupdate'/'seeked' event, unthrottled by the 10s progress-save
    // interval — specifically so it starts the moment the threshold is
    // crossed rather than waiting for persist()'s own throttled cadence to
    // catch up. That gap mattered: persist() only runs every 10 real
    // seconds (or at unmount), so a viewer who crosses 90% via a seek and
    // then immediately navigates away could hit unmount as the very FIRST
    // persist() call to observe completion, giving this async advance (a
    // check-then-maybe-write round trip, see below) a head start of exactly
    // zero — which is what made the "old episode flashes before flipping"
    // gap visible in the first place. Hooking every position update instead
    // means the advance has however long the user keeps watching/interacting
    // after crossing 90% as its head start, which in every realistic case is
    // far more than the round-trip needs; guarded by nextEpisodeAdvancedRef
    // so the (cheap) ratio check on every tick only ever does real async
    // work once.
    function maybeAdvanceFrontier() {
      if (!s || nextEpisodeAdvancedRef.current || !s.nextEpisode) return
      const { time, duration } = lastKnownRef.current
      if (duration <= 0 || time / duration < COMPLETED_THRESHOLD) return
      nextEpisodeAdvancedRef.current = true
      const next = s.nextEpisode
      // upsert_watch_progress overwrites position_seconds unconditionally on
      // every save, so this has to check for an existing row on the next
      // episode first — otherwise a viewer who'd already made real progress
      // there in an earlier session would get silently reset to 0.
      getEpisodeProgress(next.episodeUrl)
        .then((existing) => {
          const patched: Partial<ProgressEntry> = existing
            ? {
                episode_url: next.episodeUrl,
                season: next.season,
                episode_number: next.episodeNumber,
                episode_title: next.episodeTitle ?? '',
                position_seconds: existing.position_seconds,
                duration_seconds: existing.duration_seconds,
                completed: existing.completed,
                preview_url: existing.preview_url,
              }
            : {
                episode_url: next.episodeUrl,
                season: next.season,
                episode_number: next.episodeNumber,
                episode_title: next.episodeTitle ?? '',
                position_seconds: 0,
                duration_seconds: 0,
                completed: false,
                preview_url: undefined,
              }
          // Always writes — even when a row already exists — specifically to
          // force `started: true` on it. get_continue_watching's `started = 1`
          // filter (db.py) is otherwise the actual gate on becoming the
          // reported frontier, and the backend infers `started` purely from
          // `position_seconds > 30`: a *pre-existing* row for the next
          // episode (e.g. a stray few-second dip from earlier, or from this
          // exact advance flow running before this fix existed) can sit there
          // with position well under 30s and started=0 forever, silently
          // excluded from the frontier query no matter how "should be the
          // frontier now" it obviously is — leaving the OLD (real,
          // started=1) finished episode as the reported frontier
          // indefinitely, which is exactly the "shows the old episode, then
          // only later flips" symptom this whole mechanism exists to
          // prevent. The write itself is a no-op for position/duration/
          // completed when reusing `existing`'s own values (upsert_watch_
          // progress overwrites unconditionally, but with the same values
          // that's harmless) — only `started` actually changes.
          const write = saveProgress({
            episode_url: next.episodeUrl,
            series_title: s.seriesTitle,
            series_url: s.seriesUrl,
            season: next.season,
            episode_number: next.episodeNumber,
            episode_title: next.episodeTitle,
            position_seconds: existing?.position_seconds ?? 0,
            duration_seconds: existing?.duration_seconds ?? 0,
            completed: existing?.completed ?? false,
            started: true,
          })
          return write.then(() => {
            queryClient.setQueryData<ProgressEntry[]>(['progress', 'continue'], (old) =>
              old?.map((item) => (item.series_url === s.seriesUrl ? { ...item, ...patched } : item)),
            )
          })
        })
        .catch(() => {
          // The advance lookup/write itself failed — fall back to at least
          // showing the finished episode's real state instead of nothing,
          // and leave it to ContinueCell's own client-side fallback query
          // (findNextEpisodeAfter, gated on p.completed) to resolve the next
          // episode the slower way.
          queryClient.setQueryData<ProgressEntry[]>(['progress', 'continue'], (old) =>
            old?.map((item) =>
              item.episode_url === s.episodeUrl
                ? { ...item, position_seconds: lastKnownRef.current.time, duration_seconds: lastKnownRef.current.duration, completed: true }
                : item,
            ),
          )
        })
    }

    // Tracked on every tick — and on every seek, which updates currentTime
    // immediately but doesn't wait for the next timeupdate tick to reflect
    // it — and read from here, not from videoRef.current, when this effect's
    // own cleanup runs on unmount. HlsPlayer is a child component whose own
    // cleanup (hls.destroy()) runs before this parent effect's cleanup,
    // which can already reset/detach the <video> element's currentTime by
    // the time persist() would otherwise read it live — silently saving a
    // near-zero position and discarding whatever the user just watched.
    function trackTime() {
      const v = videoRef.current
      if (v) lastKnownRef.current = { time: v.currentTime, duration: v.duration || 0 }
      maybeAdvanceFrontier()
    }

    function onTimeUpdate() {
      trackTime()
      const now = Date.now()
      if (now - lastSaved >= PROGRESS_SAVE_INTERVAL_MS) {
        lastSaved = now
        persist()
      }
    }

    function onEnded() {
      persist(true)
    }

    video?.addEventListener('timeupdate', onTimeUpdate)
    video?.addEventListener('seeked', trackTime)
    video?.addEventListener('ended', onEnded)
    return () => {
      video?.removeEventListener('timeupdate', onTimeUpdate)
      video?.removeEventListener('seeked', trackTime)
      video?.removeEventListener('ended', onEnded)
      persist()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s, streamUrl])

  function goToNext() {
    if (!s?.nextEpisode) return
    // Guards against a repeat click on the "next episode" button/card, and
    // against a manual click racing the auto-advance countdown reaching
    // zero at the same moment — either way, only the first call proceeds.
    if (!claimNavigation()) return
    // Navigates immediately — language is already known synchronously
    // (carried over from the episode we're leaving), but *this* hop's own
    // next-episode-after-that isn't, and used to be awaited here before
    // navigating at all. Left for DownloadPlayPage to resolve after arrival
    // instead, same reasoning as HomePage's resumeContinueWatching: without
    // it, the episode we're jumping to would start with hasNext false,
    // silently disabling auto-advance for every episode after the first one
    // in a binge chain, *and* the click would sit unresponsive for a
    // network round-trip with nothing visibly happening in the meantime.
    const downloadState: DownloadPlayState = {
      episodeUrl: s.nextEpisode.episodeUrl,
      seriesTitle: s.seriesTitle,
      seriesUrl: s.seriesUrl,
      season: s.nextEpisode.season,
      episodeNumber: s.nextEpisode.episodeNumber,
      episodeTitle: s.nextEpisode.episodeTitle,
      absoluteEpisodeNumber: s.nextEpisode.absoluteEpisodeNumber,
      language: s.language,
      provider: s.provider,
      customPathId: s.customPathId,
    }
    navigate('/download-play', { replace: true, state: downloadState })
    releaseNavigation()
  }

  // Switch this episode to another language: progress is saved by the
  // tracking effect's cleanup when we leave, and picked up again as the
  // resume position. The choice also becomes the series' language for this
  // profile, so the following episodes continue in it.
  function switchLanguage(language: string) {
    if (!s || language === s.language || !claimNavigation()) return
    const providers = languageProviders[language] ?? []
    setSeriesLanguage(s.seriesUrl, language).catch(() => {})
    const downloadState: DownloadPlayState = {
      episodeUrl: s.episodeUrl,
      seriesTitle: s.seriesTitle,
      seriesUrl: s.seriesUrl,
      season: s.season,
      episodeNumber: s.episodeNumber,
      episodeTitle: s.episodeTitle,
      absoluteEpisodeNumber: s.absoluteEpisodeNumber,
      language,
      provider: providers.includes(s.provider) ? s.provider : providers[0] ?? s.provider,
      customPathId: s.customPathId,
      nextEpisode: s.nextEpisode,
      languageSwitch: { previousLanguage: s.language },
    }
    navigate('/download-play', { replace: true, state: downloadState })
    releaseNavigation()
  }

  // A direct stream died (hoster dropped the connection, token expired,
  // segments in a format the browser can't play, …): fall back to the old
  // download-and-play path for this episode. Progress saved so far is
  // picked up again as the resume position once the download is done.
  function handleStreamError(reason: string) {
    if (!s?.live) {
      setFailed(true)
      return
    }
    if (streamFallbackRef.current) return
    streamFallbackRef.current = true
    console.warn('Direct stream failed, falling back to download:', reason)
    const downloadState: DownloadPlayState = {
      episodeUrl: s.episodeUrl,
      seriesTitle: s.seriesTitle,
      seriesUrl: s.seriesUrl,
      season: s.season,
      episodeNumber: s.episodeNumber,
      episodeTitle: s.episodeTitle,
      absoluteEpisodeNumber: s.absoluteEpisodeNumber,
      language: s.language,
      provider: s.provider,
      customPathId: s.customPathId,
      nextEpisode: s.nextEpisode,
      forceDownload: true,
    }
    navigate('/download-play', { replace: true, state: downloadState })
  }

  if (!s) {
    navigate('/', { replace: true })
    return null
  }

  return (
    <div className="player-page" ref={containerRef} onPlaying={() => setNeedsPlay(false)}>
      {/* Always mounted (even before streamUrl resolves) so the <video> DOM
          node — and therefore videoRef.current — exists from PlayerPage's
          first render. PlayerControls' listener-attaching effect runs once
          on mount with dependency [videoRef] (a stable ref object that never
          changes identity), so if HlsPlayer mounted conditionally later, that
          effect would already be done running with videoRef.current still
          null and would never re-attach listeners to the real element. */}
      <HlsPlayer
        src={streamUrl ?? ''}
        kind={s.live?.kind}
        native={!!s.live && (form === 'tv' || 'WebKitPlaybackTargetAvailabilityEvent' in window)}
        protectedPlaylist={!s.live}
        onLoadedMetadata={handleLoadedMetadata}
        onFatalError={handleStreamError}
        ref={videoRef}
      />
      {needsPlay && !failed && (
        <div className="player-notice play-prompt" role="status">
          {form === 'tv' ? 'Zum Starten OK drücken' : 'Zum Starten klicken oder Enter drücken'}
        </div>
      )}
      {failed && <div className="player-notice" role="alert">Video nicht verfügbar. Bitte zurückgehen und erneut starten.</div>}
      <PlayerControls
        videoRef={videoRef}
        containerRef={containerRef}
        title={s.seriesTitle}
        subtitle={`S${String(s.season).padStart(2, '0')}E${String(s.episodeNumber).padStart(2, '0')}${
          s.absoluteEpisodeNumber != null ? ` · Episode ${s.absoluteEpisodeNumber} gesamt` : ''
        }${s.episodeTitle ? ` — ${s.episodeTitle}` : ''}`}
        onBack={() => navigate(-1)}
        skipTimes={skipTimes}
        thumbnails={thumbnails}
        hasNext={!!s.nextEpisode}
        onNext={goToNext}
        languages={sortLanguages(Object.keys(languageProviders))}
        currentLanguage={s.language}
        onLanguage={switchLanguage}
      />
      {form === 'pc' && <DesktopTools state={s} root={containerRef} skip={skipTimes} />}
    </div>
  )
}

// Mount additions inside the shared chrome so its visibility timer and
// fullscreen container also govern the desktop controls.
function DesktopTools({ state: s, root, skip }: {
  state: PlayerState
  root: React.RefObject<HTMLDivElement | null>
  skip: SkipTimes | null
}) {
  const navigate = useNavigate()
  const [bar, setBar] = useState<HTMLElement | null>(null)
  const [track, setTrack] = useState<HTMLElement | null>(null)
  const [duration, setDuration] = useState(0)
  const [hover, setHover] = useState<number | null>(null)
  const [open, setOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const panel = useRef<HTMLDialogElement>(null)
  const episodes = useQuery({
    queryKey: ['player-season', s.seriesUrl, s.season],
    enabled: open,
    queryFn: async () => {
      const seasons = await getSeasons(s.seriesUrl)
      const season = seasons.find(item => item.season_number === s.season)
      return season ? getEpisodes(season.url) : []
    },
  })

  useEffect(() => {
    const host = root.current
    if (!host) return
    const video = host.querySelector('video')
    const scrub = host.querySelector<HTMLElement>('.pl-track-wrap')
    if (!video || !scrub) return
    setBar(host.querySelector('.pl-topright'))
    setTrack(scrub)
    const update = () => setDuration(Number.isFinite(video.duration) ? video.duration : 0)
    const move = (event: MouseEvent) => {
      const rect = scrub.getBoundingClientRect()
      setHover(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)))
    }
    const leave = () => setHover(null)
    update()
    video.addEventListener('durationchange', update)
    scrub.addEventListener('mousemove', move)
    scrub.addEventListener('mouseleave', leave)
    return () => {
      video.removeEventListener('durationchange', update)
      scrub.removeEventListener('mousemove', move)
      scrub.removeEventListener('mouseleave', leave)
    }
  }, [root])

  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => setNotice(''), 3500)
    return () => clearTimeout(id)
  }, [notice])

  useEffect(() => {
    const host = root.current
    if (!host) return
    const actions: Record<string, string> = {
      j: '.pl-cmain button:first-child', k: '.play', l: '.pl-cmain button:last-child',
      m: '.pl-vol-btn', c: '.pl-lang-btn', f: '.pl-topright button', n: '.pl-cside > button',
    }
    const key = (event: KeyboardEvent) => {
      if (panel.current?.open) {
        event.stopImmediatePropagation()
        return
      }
      if (event.ctrlKey || event.metaKey || event.altKey || host.querySelector('.pl-lang-menu')) return
      const k = event.key.toLowerCase()
      const selector = actions[k]
      if (!selector) return
      event.preventDefault()
      if (!event.repeat || k === 'j' || k === 'l') host.querySelector<HTMLButtonElement>(selector)?.click()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [root])

  async function external(mode: 'pip' | 'cast') {
    const video = root.current!.querySelector('video')!
    try {
      if (mode === 'cast') await video.remote.prompt()
      else if (document.pictureInPictureElement) await document.exitPictureInPicture()
      else await video.requestPictureInPicture()
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      setNotice(mode === 'pip' ? 'Bild-in-Bild ist nicht verfügbar.' : 'Kein Cast-Gerät verfügbar.')
    }
  }

  const seconds = Math.floor((hover ?? 0) * duration)
  return <>
    {bar && createPortal(<div className="desktop-actions">
      <button title="Folgen" aria-label="Folgen" onClick={() => {
        setOpen(true)
        panel.current?.showModal()
      }}><Glyph name="eps" /></button>
      <button title="Bild-in-Bild" aria-label="Bild-in-Bild" onClick={() => external('pip')}><Glyph name="pip" /></button>
      <button title="Cast" aria-label="Cast" onClick={() => external('cast')}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M3 9V5h18v14h-7M2 12a9 9 0 0 1 9 9M2 16a5 5 0 0 1 5 5M2 20h1v1" />
        </svg>
      </button>
    </div>, bar)}
    {track && duration > 0 && createPortal(<>
      {[skip?.op, skip?.ed].map((part, i) => part && part.start < duration &&
        <span key={i} className="chapter-mark" title={i ? 'Abspann' : 'Opening'}
          style={{ left: (part.start / duration) * 100 + '%' }} />)}
      {hover !== null && <span className="hover-clock" style={{ left: hover * 100 + '%' }}>
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
      </span>}
    </>, track)}
    {notice && <div role="status" className="player-notice">{notice}</div>}
    <dialog ref={panel} className="episode-panel" aria-label="Folgen" onClose={() => setOpen(false)}>
      <button className="btn btn-ghost" onClick={() => panel.current?.close()}>Schließen · Esc</button>
      <h2>{s.seriesTitle}</h2>
      <p>Staffel {s.season}</p>
      {episodes.isPending ? 'Folgen werden geladen…' : !episodes.data?.length ? 'Keine Folgen verfügbar.' :
        episodes.data.map(ep => <button key={ep.url} aria-current={ep.url === s.episodeUrl}
          onClick={() => {
            panel.current?.close()
            if (ep.url === s.episodeUrl || !claimNavigation()) return
            const state: DownloadPlayState = {
              seriesUrl: s.seriesUrl, seriesTitle: s.seriesTitle, season: s.season,
              episodeUrl: ep.url, episodeNumber: ep.episode_number, episodeTitle: ep.title_de || ep.title_en,
              absoluteEpisodeNumber: ep.absolute_episode_number, language: s.language,
              provider: s.provider, customPathId: s.customPathId,
            }
            navigate('/download-play', { replace: true, state })
            releaseNavigation()
          }}>Folge {ep.episode_number} · {ep.title_de || ep.title_en || s.seriesTitle}</button>)}
    </dialog>
  </>
}
