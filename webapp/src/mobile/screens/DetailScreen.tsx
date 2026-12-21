import { downloadEpisode, savedEpisodes, type DownloadProgress } from '../offlineDownloads'
import { useRef, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getEpisodes, getPreferredLanguage, getSeasons, getSeriesDetail, setSeriesLanguage, type Episode } from '../../api/series'
import { getActiveProfileId } from '../../api/client'
import { getAllProgress, type ProgressEntry } from '../../api/stream'
import { addToWatchlist, isInWatchlist, removeFromWatchlist } from '../../api/watchlist'
import { useCast } from '../CastContext'
import { ErrorBox, OptionRow, Poster, ProgressLine, Sheet, Skel, StateBox, useMToast, usePlay } from '../components'
import { epCode, languageLabel, remainingLabel, shortLanguageLabel, sortLanguages } from '../format'
import { MIcon } from '../icons'
import type { PlayItem } from '../types'

export function DetailScreen() {
  const [params] = useSearchParams()
  const seriesUrl = params.get('url') || ''
  const initialTitle = params.get('title') || ''
  const play = usePlay()
  const cast = useCast()
  const toast = useMToast()
  const queryClient = useQueryClient()

  const detail = useQuery({ queryKey: ['m-series', seriesUrl], queryFn: () => getSeriesDetail(seriesUrl), enabled: !!seriesUrl })
  const seasons = useQuery({ queryKey: ['m-seasons', seriesUrl], queryFn: () => getSeasons(seriesUrl), enabled: !!seriesUrl })
  const inList = useQuery({ queryKey: ['m-inlist', seriesUrl], queryFn: () => isInWatchlist(seriesUrl), enabled: !!seriesUrl })
  const prefLang = useQuery({ queryKey: ['m-lang', seriesUrl], queryFn: () => getPreferredLanguage(seriesUrl), enabled: !!seriesUrl })
  // Polled like the web app's detail page, so progress stays current after
  // coming back from the player or while a TV plays this series.
  const progressQ = useQuery({
    queryKey: ['m-progress-all'],
    queryFn: () => getAllProgress({ limit: 500 }),
    refetchInterval: 8000,
    refetchOnMount: 'always',
  })
  const progress = useMemo(() => {
    const map = new Map<string, ProgressEntry>()
    for (const p of progressQ.data ?? []) if (p.series_url === seriesUrl) map.set(p.episode_url, p)
    return map
  }, [progressQ.data, seriesUrl])

  const [seasonIndex, setSeasonIndex] = useState<number | null>(null)
  const [language, setLanguage] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [optionsFor, setOptionsFor] = useState<Episode | null>(null)
  const [langSheet, setLangSheet] = useState(false)
  const navigate = useNavigate()

  useEffect(() => {
    if (prefLang.data && language === null) setLanguage(prefLang.data)
  }, [prefLang.data, language])

  // Start on the season of the furthest-watched episode.
  useEffect(() => {
    if (seasonIndex !== null || !seasons.data?.length || !progressQ.isFetched) return
    let frontier: ProgressEntry | null = null
    for (const p of progress.values()) {
      if (!frontier || p.season * 10000 + p.episode_number > frontier.season * 10000 + frontier.episode_number) frontier = p
    }
    const idx = seasons.data.findIndex((s) => s.season_number === frontier?.season)
    setSeasonIndex(idx >= 0 ? idx : 0)
  }, [seasons.data, progress, progressQ.isFetched, seasonIndex])

  const season = seasons.data?.[Math.max(0, Math.min(seasonIndex ?? 0, (seasons.data?.length ?? 1) - 1))]
  const episodes = useQuery({ queryKey: ['m-episodes', season?.url], queryFn: () => getEpisodes(season!.url), enabled: !!season })
  const epList = episodes.data ?? []
  const title = detail.data?.title || initialTitle

  const offlineTask = useRef<AbortController | null>(null)
  const [offline, setOffline] = useState<{ url: string; progress: DownloadProgress | null; error?: string }>()
  const localEpisodes = useQuery({ queryKey: ['offline-episodes', getActiveProfileId()], queryFn: () => savedEpisodes() })
  const offlineRunning = offline?.progress != null
  useEffect(() => () => offlineTask.current?.abort(), [])

  async function saveOffline(episode: Episode) {
    if (offlineTask.current) return
    const task = new AbortController()
    offlineTask.current = task
    const url = episode.url
    setOffline({ url, progress: { phase: 'checking' } })
    try {
      await downloadEpisode(item(episode), task.signal, progress => setOffline({ url, progress }))
      await localEpisodes.refetch()
      setOffline({ url, progress: null })
    } catch (error) {
      setOffline({ url, progress: null, error: task.signal.aborted
        ? 'Download abgebrochen.' : error instanceof Error ? error.message : 'Download fehlgeschlagen.' })
    } finally {
      offlineTask.current = null
    }
  }

  const item = (ep: Episode): PlayItem => ({
    episodeUrl: ep.url,
    seriesTitle: title,
    seriesUrl,
    season: season?.season_number ?? 1,
    episodeNumber: ep.episode_number,
    episodeTitle: (ep.title_de || ep.title_en || '').trim() || undefined,
    absoluteEpisodeNumber: ep.absolute_episode_number,
    language: language ?? undefined,
    folder: ep.downloaded ? ep.folder : null,
  })

  // "Weiterschauen": the furthest episode of this season that was started
  // and not finished, else the one after the furthest finished one.
  const nextUp = useMemo(() => {
    if (!epList.length) return null
    const watched = epList.filter((e) => progress.has(e.url))
    if (!watched.length) return epList[0]
    const furthest = watched.reduce((a, b) => (b.episode_number > a.episode_number ? b : a))
    if (!progress.get(furthest.url)?.completed) return furthest
    return epList.find((e) => e.episode_number > furthest.episode_number) ?? furthest
  }, [epList, progress])

  const available = sortLanguages(epList.flatMap((e) => e.available_languages ?? []))
  const languageOptions = language && !available.includes(language) ? [...available, language] : available

  const toggleList = async () => {
    try {
      if (inList.data) await removeFromWatchlist(seriesUrl)
      else await addToWatchlist(seriesUrl, title, detail.data?.poster_url)
      queryClient.setQueryData(['m-inlist', seriesUrl], !inList.data)
      queryClient.invalidateQueries({ queryKey: ['m-watchlist'] })
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    }
  }

  const pickLanguage = (lang: string) => {
    setLangSheet(false)
    setLanguage(lang)
    setSeriesLanguage(seriesUrl, lang).catch(() => {})
  }

  const backdrop = detail.data?.backdrop_url || detail.data?.poster_url
  const meta = [detail.data?.release_year, (detail.data?.genres ?? []).slice(0, 3).join(' · ')].filter(Boolean).join('  ·  ')
  const started = nextUp ? progress.has(nextUp.url) : false
  const seasonNo = season?.season_number ?? 1
  const nextTitle = nextUp ? (nextUp.title_de || nextUp.title_en || '').trim() : ''
  const back = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate('/'))

  return (
    <>
      <div className="m-scroll m-scroll--detail">
        <div className="m-dh">
          <Poster title="" image={backdrop} className="m-dh__img" />
          <div className="m-dh__shade" />
          <div className="m-dh__bar">
            <button type="button" className="m-icon-btn m-icon-btn--glass" aria-label="Zurück" onClick={back}>
              <MIcon name="back" />
            </button>
            <button
              type="button"
              className={'m-icon-btn m-icon-btn--glass' + (cast.target ? ' m-accent' : '')}
              aria-label="Auf TV abspielen"
              onClick={() => cast.setSheetOpen(true)}
            >
              <MIcon name={cast.target ? 'castOn' : 'cast'} />
            </button>
          </div>
          <div className="m-dh__ti">
            <h1>{title}</h1>
            {meta && <p>{meta}</p>}
          </div>
        </div>

        <div className="m-quick">
          <button type="button" disabled={languageOptions.length === 0} onClick={() => setLangSheet(true)}>
            <MIcon name="translate" size={22} />
            <span>{language ? languageLabel(language).split(' · ')[0] : 'Sprache'}</span>
          </button>
          <button type="button" className={inList.data ? 'on' : ''} aria-pressed={!!inList.data} onClick={toggleList}>
            <MIcon name={inList.data ? 'bookmark' : 'bookmarkOutline'} size={22} />
            <span>{inList.data ? 'Auf der Liste' : 'Meine Liste'}</span>
          </button>
          <button type="button" className={cast.target ? 'on' : ''} onClick={() => cast.setSheetOpen(true)}>
            <MIcon name={cast.target ? 'castOn' : 'tv'} size={22} />
            <span>{cast.target ? cast.target.name : 'Auf TV'}</span>
          </button>
        </div>

        {detail.data?.description && (
          <>
            <p className={'m-desc' + (expanded ? ' expanded' : '')}>{detail.data.description}</p>
            <button type="button" className="m-more-link" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
              {expanded ? 'Weniger' : 'Mehr'}
            </button>
          </>
        )}

        {seasons.isError && (
          <ErrorBox title="Staffeln nicht erreichbar" message={String((seasons.error as Error).message)} onRetry={() => seasons.refetch()} />
        )}
        {(seasons.data?.length ?? 0) > 1 && (
          <div className="m-tabs" role="tablist">
            {seasons.data!.map((s, i) => (
              <button
                key={s.url}
                type="button"
                role="tab"
                aria-selected={i === (seasonIndex ?? 0)}
                className={i === (seasonIndex ?? 0) ? 'active' : ''}
                onClick={() => setSeasonIndex(i)}
              >
                {s.are_movies ? 'Filme' : `Staffel ${s.season_number}`}
              </button>
            ))}
          </div>
        )}

        {(seasons.isLoading || (episodes.isLoading && !!season)) && (
          <div aria-busy="true" aria-label="Folgen laden">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="m-ep">
                <Skel className="m-ep__thumb" />
                <div className="m-ep__tx">
                  <Skel className="m-sk--line" />
                  <Skel className="m-sk--line m-sk--short" />
                </div>
              </div>
            ))}
          </div>
        )}
        {episodes.isError && (
          <ErrorBox title="Folgen nicht erreichbar" message={String((episodes.error as Error).message)} onRetry={() => episodes.refetch()} />
        )}
        {episodes.data && epList.length === 0 && <StateBox icon="info" title="Keine Folgen" text="Für diese Staffel sind noch keine Folgen verfügbar." />}

        <div className="m-episodes">
          {epList.map((ep) => {
            const p = progress.get(ep.url)
            const epTitle = (ep.title_de || ep.title_en || '').trim() || `Folge ${ep.episode_number}`
            const fraction = p && !p.completed && p.duration_seconds > 0 ? p.position_seconds / p.duration_seconds : 0
            const left = p && !p.completed ? remainingLabel(p.position_seconds, p.duration_seconds) : null
            const saved = localEpisodes.data?.has(ep.url)
            const status = offline?.url === ep.url ? offline : undefined
            return (
              <div key={ep.url} className="m-offline-episode">
                <div className="m-ep">
                  <button type="button" className="m-ep__main" onClick={() => play(item(ep))} aria-label={`Folge ${ep.episode_number}: ${epTitle} abspielen`}>
                    <span className="m-ep__thumb">
                      {ep.preview_url ? <img src={ep.preview_url} alt="" loading="lazy" /> : <span className="m-ep__num">{ep.episode_number}</span>}
                      {fraction > 0 && <ProgressLine fraction={fraction} className="m-ep__progress" />}
                      {p?.completed && (
                        <span className="m-ep__done" aria-hidden="true">
                          <MIcon name="check" size={16} />
                        </span>
                      )}
                    </span>
                    <span className="m-ep__tx">
                      <strong>
                        {ep.episode_number}. {epTitle}
                      </strong>
                      <span className="m-ep__meta">
                        {ep.downloaded && (
                          <span title="Auf dem Server gespeichert" aria-label="Auf dem Server gespeichert" className="m-ep__dl">
                            <MIcon name="downloadDone" size={14} />
                          </span>
                        )}
                        {p?.completed ? (
                          <span className="m-accent">Gesehen</span>
                        ) : left ? (
                          <span className="m-ep__rest">{left}</span>
                        ) : (
                          <span>{sortLanguages(ep.available_languages ?? []).map(shortLanguageLabel).join(' · ')}</span>
                        )}
                      </span>
                    </span>
                  </button>
                  {saved ? <a className="m-icon-btn m-offline-ready" href="/offline.html" aria-label="Offline-Downloads öffnen">
                    <MIcon name="downloadDone" />
                  </a> : <button type="button" className="m-icon-btn" disabled={offlineRunning}
                    aria-label={`Folge ${ep.episode_number} herunterladen`} onClick={() => void saveOffline(ep)}>
                    <MIcon name="download" />
                  </button>}
                  {cast.target ? (
                    <button type="button" className="m-icon-btn" aria-label="Abspiel-Optionen" onClick={() => setOptionsFor(ep)}>
                      <MIcon name="more" />
                    </button>
                  ) : (
                    <span className="m-accent m-ep__play" aria-hidden="true">
                      <MIcon name="play" />
                    </span>
                  )}
                </div>
                {(saved || status) && <div className="m-offline-status">
                  {saved ? <a className="m-offline-ready" href="/offline.html">Offline verfügbar · Öffnen</a> : status?.progress ? <>
                    <div className="m-offline-statusline">
                      <span>{downloadText(status.progress)}</span>
                      <button className="m-btn m-btn--outline" onClick={() => offlineTask.current?.abort()}>Abbrechen</button>
                    </div>
                    <progress max={100} value={downloadPercent(status.progress)} aria-label="Downloadfortschritt" />
                    <small>Seite bis zum Abschluss geöffnet lassen.</small>
                  </> : status?.error && <div className="m-offline-statusline" role="status">
                    <span>{status.error}</span>
                    <button className="m-btn m-btn--outline" disabled={offlineRunning} onClick={() => void saveOffline(ep)}>Erneut versuchen</button>
                  </div>}
                </div>}
              </div>
            )
          })}
        </div>
      </div>

      <div className="m-cta">
        <button type="button" className="m-btn m-btn--primary m-cta__main" disabled={!nextUp} onClick={() => nextUp && play(item(nextUp))}>
          <MIcon name={cast.target ? 'tv' : 'play'} size={24} />
          <span className="m-cta__tx">
            <strong>{nextUp ? (started ? 'Weiterschauen' : 'Abspielen') : 'Abspielen'}</strong>
            {nextUp && (
              <small>
                {epCode(seasonNo, nextUp.episode_number)}
                {nextTitle ? ` · ${nextTitle}` : ''}
                {cast.target ? ` · auf ${cast.target.name}` : ''}
              </small>
            )}
          </span>
        </button>
      </div>

      {langSheet && (
        <Sheet title="Sprache" onClose={() => setLangSheet(false)}>
          <div role="radiogroup" aria-label="Sprache">
            {languageOptions.map((l) => (
              <OptionRow key={l} title={languageLabel(l)} selected={l === language} onClick={() => pickLanguage(l)} />
            ))}
          </div>
          <p className="m-sheet__text">Gilt für diese Serie und wird für dein Profil gemerkt.</p>
        </Sheet>
      )}

      {optionsFor && cast.target && (
        <Sheet title={`Folge ${optionsFor.episode_number} abspielen`} onClose={() => setOptionsFor(null)}>
          <button
            type="button"
            className="m-target"
            onClick={() => {
              play(item(optionsFor))
              setOptionsFor(null)
            }}
          >
            <span className="m-target__ic">
              <MIcon name="tv" size={22} />
            </span>
            <span className="m-target__text">
              <strong>Auf {cast.target.name}</strong>
              <span>Auf dem Fernseher starten</span>
            </span>
          </button>
          <button
            type="button"
            className="m-target"
            onClick={() => {
              play(item(optionsFor), true)
              setOptionsFor(null)
            }}
          >
            <span className="m-target__ic">
              <MIcon name="phone" size={22} />
            </span>
            <span className="m-target__text">
              <strong>Auf diesem Handy</strong>
              <span>Hier im Player ansehen</span>
            </span>
          </button>
        </Sheet>
      )}
    </>
  )
}

function downloadPercent(progress: DownloadProgress): number | undefined {
  if (progress.phase === 'server' && typeof progress.percent === 'number') {
    return Math.max(0, Math.min(100, Math.round(progress.percent)))
  }
  if (progress.phase === 'transfer' && progress.total > 0) {
    return Math.min(99, Math.floor(100 * progress.received / progress.total))
  }
}

function downloadText(progress: DownloadProgress): string {
  switch (progress.phase) {
    case 'checking': return 'Folge wird geprüft …'
    case 'queued': return 'Wartet auf den Server …'
    case 'server': return 'Server lädt die Folge herunter …'
    case 'packaging': return 'Video wird für Offline vorbereitet …'
    case 'saving': return 'Download wird gespeichert …'
    case 'transfer': {
      const current = (progress.received / 1048576).toFixed(1)
      if (!progress.total) return current + ' MB geladen'
      const total = (progress.total / 1048576).toFixed(1)
      return `Download · ${current} von ${total} MB · ${downloadPercent(progress)} %`
    }
  }
}
