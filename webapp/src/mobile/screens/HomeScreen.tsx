import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueries, useQuery } from '@tanstack/react-query'
import { getNewAnimes, getNewSeries, getPopularAnimes, getPopularMovies, getPopularSeries, type BrowseItem } from '../../api/browse'
import { getAllProgress, type ProgressEntry } from '../../api/stream'
import { Poster, PosterCard, ProgressLine, SectionTitle, Skel, StateBox, TopBar, openSeries, usePlay } from '../components'
import { epCode, remainingLabel } from '../format'
import { InstallBanner } from '../InstallHint'
import { MIcon } from '../icons'

const RAILS: { title: string; key: string; fn: () => Promise<BrowseItem[]>; kind: 'anime' | 'series' | 'movies' }[] = [
  { title: 'Neue Anime', key: 'new-animes', fn: getNewAnimes, kind: 'anime' },
  { title: 'Beliebte Anime', key: 'popular-animes', fn: getPopularAnimes, kind: 'anime' },
  { title: 'Neue Serien', key: 'new-series', fn: getNewSeries, kind: 'series' },
  { title: 'Beliebte Serien', key: 'popular-series', fn: getPopularSeries, kind: 'series' },
  { title: 'Beliebte Filme', key: 'popular-movies', fn: getPopularMovies, kind: 'movies' },
]

export function HomeScreen() {
  const play = usePlay()
  const navigate = useNavigate()
  const cont = useQuery({
    queryKey: ['m-continue'],
    queryFn: () => getAllProgress({ continueOnly: true, limit: 20 }),
    refetchOnMount: 'always',
  })
  const rails = useQueries({
    queries: RAILS.map((r) => ({ queryKey: ['m-rail', r.key], queryFn: r.fn, staleTime: 5 * 60_000 })),
  })
  const loading = rails.some((r) => r.isLoading)
  const allFailed = rails.every((r) => r.isError)
  const hero = (rails[0].data ?? []).slice(0, 4)
  const hasContinue = (cont.data?.length ?? 0) > 0

  return (
    <>
      <TopBar title="Start" logo />
      <div className="m-scroll">
        <InstallBanner />
        {loading && hero.length === 0 && <HeroSkeleton />}
        {hero.length > 0 && <Hero items={hero} />}

        {hasContinue && (
          <>
            <SectionTitle>Weiterschauen</SectionTitle>
            <div className="m-rail">
              {cont.data!.map((p) => (
                <ContinueCard
                  key={p.episode_url}
                  entry={p}
                  onClick={() =>
                    play({
                      episodeUrl: p.episode_url,
                      seriesTitle: p.series_title || '',
                      seriesUrl: p.series_url || '',
                      season: p.season,
                      episodeNumber: p.episode_number,
                      episodeTitle: p.episode_title || undefined,
                    })
                  }
                />
              ))}
            </div>
          </>
        )}

        {allFailed && (
          <StateBox
            icon="error"
            tone="error"
            title="Inhalte konnten nicht geladen werden"
            text={hasContinue ? 'Dein „Weiterschauen“ funktioniert trotzdem. Prüfe die Verbindung und versuche es erneut.' : 'Prüfe die Verbindung zum Server und versuche es erneut.'}
            action={{ label: 'Erneut versuchen', icon: 'refresh', onClick: () => rails.forEach((r) => void r.refetch()) }}
          />
        )}

        {loading && !allFailed && <RailSkeleton />}

        {RAILS.map((r, i) => {
          const data = rails[i].data
          if (!data?.length) return null
          return (
            <section key={r.key}>
              <SectionTitle onAll={() => navigate(`/?tab=entdecken&kind=${r.kind}`)}>{r.title}</SectionTitle>
              <div className="m-rail">
                {data.map((it) => (
                  <div key={it.url} className="m-rail__poster">
                    <PosterCard title={it.title} image={it.poster_url} onClick={() => openSeries(navigate, it.url, it.title)} />
                  </div>
                ))}
              </div>
            </section>
          )
        })}
      </div>
    </>
  )
}

function HeroSkeleton() {
  return (
    <>
      <Skel className="m-hero-sk" />
      <div className="m-pagedots" aria-hidden="true">
        <i className="on" />
        <i />
        <i />
      </div>
    </>
  )
}

function RailSkeleton() {
  return (
    <div aria-busy="true" aria-label="Lädt">
      <Skel className="m-sk--title" />
      <div className="m-rail">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="m-rail__poster">
            <Skel className="m-sk--poster" />
            <Skel className="m-sk--line" />
          </div>
        ))}
      </div>
    </div>
  )
}

/** Swipeable hero: backdrop, genres and the primary action in the thumb zone. */
function Hero({ items }: { items: BrowseItem[] }) {
  const navigate = useNavigate()
  const [index, setIndex] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  return (
    <>
      <div
        className="m-herotrack"
        ref={ref}
        onScroll={(e) => {
          const el = e.currentTarget
          setIndex(Math.round(el.scrollLeft / Math.max(1, el.clientWidth)))
        }}
      >
        {items.map((it) => (
          <article key={it.url} className="m-hero2">
            <Poster title={it.title} image={it.poster_url} className="m-hero2__img" />
            <div className="m-hero2__shade" />
            <div className="m-hero2__in">
              <span className="m-tag m-tag--gold">Neu</span>
              <h2>{it.title}</h2>
              {(it.genres?.length ?? 0) > 0 && <p>{it.genres!.slice(0, 3).join(' · ')}</p>}
              <button type="button" className="m-btn m-btn--primary m-btn--block" onClick={() => openSeries(navigate, it.url, it.title)}>
                <MIcon name="play" size={22} />
                Ansehen
              </button>
            </div>
          </article>
        ))}
      </div>
      {items.length > 1 && (
        <div className="m-pagedots" aria-hidden="true">
          {items.map((it, i) => (
            <i key={it.url} className={i === index ? 'on' : ''} />
          ))}
        </div>
      )}
    </>
  )
}

function ContinueCard({ entry, onClick }: { entry: ProgressEntry; onClick: () => void }) {
  const image = entry.preview_url || entry.backdrop_url || entry.poster_url
  const fraction = entry.completed ? 1 : entry.duration_seconds > 0 ? entry.position_seconds / entry.duration_seconds : 0
  const left = remainingLabel(entry.position_seconds, entry.duration_seconds)
  return (
    <button type="button" className="m-continue" onClick={onClick}>
      <div className="m-continue__image">
        <Poster title={entry.series_title || ''} image={image} className="m-poster--wide" />
        <ProgressLine fraction={fraction} className="m-continue__progress" />
      </div>
      <span className="m-card__title">{entry.series_title}</span>
      <span className="m-card__sub">
        {epCode(entry.season, entry.episode_number)}
        {left ? ` · ${left}` : entry.episode_title ? ` · ${entry.episode_title}` : ''}
      </span>
    </button>
  )
}
