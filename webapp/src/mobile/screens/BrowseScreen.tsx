import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { getAllByKind, type GridKind } from '../../api/browse'
import { ErrorBox, GridSkeleton, OptionRow, PosterGrid, Sheet, Spinner, StateBox, TopBar } from '../components'
import { MIcon } from '../icons'

const KINDS: { kind: GridKind; label: string }[] = [
  { kind: 'series', label: 'Serien' },
  { kind: 'anime', label: 'Anime' },
  { kind: 'movies', label: 'Filme' },
]

const CHIP_GENRES = 8

export function BrowseScreen() {
  const [params] = useSearchParams()
  const fromUrl = params.get('kind')
  const [kind, setKind] = useState<GridKind>(KINDS.some((k) => k.kind === fromUrl) ? (fromUrl as GridKind) : 'series')
  const [genre, setGenre] = useState<string | null>(null)
  const [filterOpen, setFilterOpen] = useState(false)
  const sentinel = useRef<HTMLDivElement>(null)
  const q = useInfiniteQuery({
    queryKey: ['m-browse', kind, genre],
    queryFn: ({ pageParam }) => getAllByKind(kind, pageParam, genre ?? undefined),
    initialPageParam: 1,
    placeholderData: keepPreviousData,
    getNextPageParam: (last) => (last.has_more ? last.page + 1 : undefined),
  })
  const items = q.data?.pages.flatMap((p) => p.results) ?? []
  const unique = items.filter((it, i) => items.findIndex((o) => o.url === it.url) === i)
  const genres = q.data?.pages[0]?.all_genres ?? []
  const total = q.data?.pages[0]?.total

  // Next page when the end of the grid scrolls into view (the "Mehr laden"
  // button below is the manual fallback).
  useEffect(() => {
    const el = sentinel.current
    if (!el) return
    const io = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && q.hasNextPage && !q.isFetchingNextPage) q.fetchNextPage()
    })
    io.observe(el)
    return () => io.disconnect()
  }, [q])

  // The chip row keeps the active genre visible even when it's past the first few.
  const chipGenres = genre && !genres.slice(0, CHIP_GENRES).includes(genre) ? [genre, ...genres.slice(0, CHIP_GENRES - 1)] : genres.slice(0, CHIP_GENRES)

  return (
    <>
      <TopBar title="Entdecken" action={<Link className="m-btn m-btn--ghost" to="/radar">Radar</Link>} />
      <div className="m-scroll">
        <div className="m-sticky">
          <div className="m-segmented" role="tablist">
            {KINDS.map((k) => (
              <button
                key={k.kind}
                type="button"
                role="tab"
                aria-selected={k.kind === kind}
                className={k.kind === kind ? 'active' : ''}
                onClick={() => {
                  setKind(k.kind)
                  setGenre(null)
                }}
              >
                {k.label}
              </button>
            ))}
          </div>
          {genres.length > 0 && (
            <div className="m-chips">
              <button
                type="button"
                className={'m-chip m-chip--filter' + (genre ? ' accent' : '')}
                aria-label="Filter öffnen"
                onClick={() => setFilterOpen(true)}
              >
                <MIcon name="filter" size={18} />
                Filter
              </button>
              <button type="button" className={'m-chip' + (genre === null ? ' active' : '')} onClick={() => setGenre(null)}>
                Alle
              </button>
              {chipGenres.map((g) => (
                <button key={g} type="button" className={'m-chip' + (genre === g ? ' active' : '')} onClick={() => setGenre(g)}>
                  {g}
                </button>
              ))}
            </div>
          )}
        </div>

        {q.isLoading && <GridSkeleton cols={3} rows={4} />}
        {unique.length > 0 && (
          <div className={q.isPlaceholderData ? 'm-dimmed' : undefined} aria-busy={q.isPlaceholderData}>
            <PosterGrid items={unique} cols={3} />
          </div>
        )}
        {q.isError && (
          <ErrorBox
            title="Katalog nicht erreichbar"
            message={String((q.error as Error).message)}
            onRetry={() => q.refetch()}
          />
        )}
        {q.isFetchingNextPage && <Spinner />}
        {!q.isLoading && !q.isError && unique.length === 0 && (
          <StateBox
            icon="search"
            title="Nichts gefunden"
            text={genre ? `In „${genre}“ gibt es hier keine Titel.` : 'Hier ist gerade nichts verfügbar.'}
            action={genre ? { label: 'Filter zurücksetzen', onClick: () => setGenre(null) } : undefined}
          />
        )}
        {q.hasNextPage && !q.isFetchingNextPage && (
          <div className="m-more-wrap">
            <button type="button" className="m-btn m-btn--outline m-btn--block" onClick={() => q.fetchNextPage()}>
              Mehr laden
            </button>
          </div>
        )}
        <div ref={sentinel} style={{ height: 1 }} />
      </div>

      {filterOpen && (
        <Sheet title="Genre filtern" onClose={() => setFilterOpen(false)}>
          <div role="radiogroup" aria-label="Genre" className="m-sheet__list">
            <OptionRow title="Alle Genres" selected={genre === null} onClick={() => setGenre(null)} />
            {genres.map((g) => (
              <OptionRow key={g} title={g} selected={genre === g} onClick={() => setGenre(g)} />
            ))}
          </div>
          <button type="button" className="m-btn m-btn--primary m-btn--block m-sheet__cta" onClick={() => setFilterOpen(false)}>
            {q.isFetching && total === undefined ? 'Lädt…' : `${total ?? unique.length} Titel anzeigen`}
          </button>
        </Sheet>
      )}
    </>
  )
}
