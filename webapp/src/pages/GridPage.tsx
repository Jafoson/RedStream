import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import {
  getAllByKind,
  getNewAnimes,
  getNewSeries,
  getPopularAnimes,
  getPopularMovies,
  getPopularSeries,
  getTmdbPoster,
  type BrowseItem,
  type GridKind,
} from '../api/browse'
import { PosterCard } from '../components/common/PosterCard'
import { goToDetail } from '../navigation/detailLink'
import { useCellFocus, useFocusEngine, useRegisterNav } from '../tv/FocusEngine'
import { useAutoScrollRow } from '../tv/alignRow'
import { useGridColumns } from '../tv/useGridColumns'
import { chunk } from '../tv/gridColumns'
import { CATALOG_TABS } from '../navigation/tabs'
import './GridPage.css'

// Only the "Alle" catalog list ships without posters — lazily backfill one
// per card via TMDB once it scrolls into view. react-query's cache already
// gives this the "session-cached, fetch once per title" behavior for free.
function GridPosterCard({
  item,
  kind,
  rowIndex,
  col,
}: {
  item: BrowseItem
  kind: GridKind
  rowIndex: number
  col: number
}) {
  const navigate = useNavigate()
  const { isFocused, onHover } = useCellFocus(rowIndex, col)
  const needsPoster = !item.poster_url
  const tmdb = useQuery({
    queryKey: ['tmdb-poster', item.title],
    queryFn: () => getTmdbPoster(item.title),
    enabled: needsPoster,
    staleTime: Infinity,
  })
  return (
    <PosterCard
      title={item.title}
      posterUrl={item.poster_url || tmdb.data}
      meta={item.genres?.join(' · ')}
      kind={kind === 'anime' ? 'anime' : kind === 'movies' ? 'movie' : 'series'}
      focused={isFocused}
      onHover={onHover}
      onClick={() => goToDetail(navigate, item.url, item.title, item.poster_url)}
    />
  )
}

const KIND_LABEL: Record<GridKind, string> = { series: 'Serien', anime: 'Anime', movies: 'Filme' }
const KIND_EYEBROW: Record<GridKind, string> = {
  series: 'SERIEN-KATALOG',
  anime: 'ANIME-KATALOG',
  movies: 'FILM-KATALOG',
}
const NEW_FETCHER: Partial<Record<GridKind, () => Promise<BrowseItem[]>>> = {
  anime: getNewAnimes,
  series: getNewSeries,
}
const POPULAR_FETCHER: Record<GridKind, () => Promise<BrowseItem[]>> = {
  anime: getPopularAnimes,
  series: getPopularSeries,
  movies: getPopularMovies,
}
type SortMode = 'all' | 'new' | 'trending'

function letterOf(title: string): string {
  const c = title.trim().charAt(0).toUpperCase()
  return /[A-Z]/.test(c) ? c : '#'
}

export interface GridPageProps {
  kind: GridKind
}

export function GridPage({ kind }: GridPageProps) {
  const navigate = useNavigate()
  const { focus, setFocus } = useFocusEngine()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const COLS = useGridColumns()
  const [sort, setSort] = useState<SortMode>('all')
  const [genre, setGenre] = useState<string>('')
  const [page, setPage] = useState(0)

  useEffect(() => {
    setPage(0)
    setSort('all')
    setGenre('')
  }, [kind])

  const allQuery = useInfiniteQuery({
    queryKey: ['grid', kind, genre],
    queryFn: ({ pageParam }) => getAllByKind(kind, pageParam, genre || undefined),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.has_more ? last.page + 1 : undefined),
    enabled: sort === 'all',
  })

  const newQuery = useQuery({
    queryKey: ['browse-new', kind],
    queryFn: () => NEW_FETCHER[kind]?.() ?? Promise.resolve([]),
    enabled: sort === 'new' && !!NEW_FETCHER[kind],
  })

  const trendingQuery = useQuery({
    queryKey: ['browse-popular', kind],
    queryFn: () => POPULAR_FETCHER[kind](),
    enabled: sort === 'trending',
  })

  const current = allQuery.data?.pages[page]
  const allItems = current?.results ?? []
  const allGenres = allQuery.data?.pages[0]?.all_genres ?? []

  const items = sort === 'all' ? allItems : sort === 'new' ? (newQuery.data ?? []) : (trendingQuery.data ?? [])
  const rows = useMemo(() => chunk(items, COLS), [items, COLS])

  const sortTabs = ['all', ...(NEW_FETCHER[kind] ? ['new'] : []), 'trending'] as SortMode[]
  const genreChips = sort === 'all' ? ['', ...allGenres] : []

  const controls = [
    CATALOG_TABS.map((t) => ({ label: t.label, active: kind === t.kind, run: () => navigate('?tab=' + t.tab) })),
    sortTabs.map((m) => ({
      label: m === 'all' ? 'Alle' : m === 'new' ? 'Neu' : 'Trend',
      active: sort === m,
      run: () => {
        setPage(0)
        setSort(m)
      },
    })),
    ...(genreChips.length
      ? [
          genreChips.map((g) => ({
            label: g || 'Alle Genres',
            active: genre === g,
            run: () => {
              setPage(0)
              setGenre(g)
            },
          })),
        ]
      : []),
  ]
  const paging = sort === 'all' && current && (page > 0 || current.has_more)
  if (paging) {
    controls.push([
      ...(page ? [{ label: '‹ Zurück', active: false, run: () => setPage(page - 1) }] : []),
      ...(current.has_more
        ? [
            {
              label: allQuery.isFetchingNextPage ? 'Lädt …' : 'Weiter ›',
              active: false,
              run: async () => {
                if (allQuery.isFetchingNextPage) return
                if (!allQuery.data?.pages[page + 1]) {
                  const result = await allQuery.fetchNextPage()
                  if (!result.data?.pages[page + 1]) return
                }
                setPage(page + 1)
              },
            },
          ]
        : []),
    ])
  }
  const gridRowStart = controls.length
  useRegisterNav(
    [...controls.map((r) => r.length), ...rows.map((r) => r.length)],
    (row, col) => {
      if (row < gridRowStart) return void controls[row][col]?.run()
      const item = rows[row - gridRowStart]?.[col]
      if (item) goToDetail(navigate, item.url, item.title, item.poster_url)
    },
    [kind, sort, genre, page, allQuery.data, allQuery.isFetchingNextPage, newQuery.data, trendingQuery.data, COLS],
  )
  useAutoScrollRow(scrollerRef)
  useEffect(() => {
    if (focus.origin === 'keyboard' && focus.region === 'content' && focus.row < gridRowStart) {
      scrollerRef.current?.querySelector('.filter.is-foc')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [focus, gridRowStart])
  useEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0
  }, [page, sort, genre, kind])

  let lastLetter = ''

  return (
    <div className="scroller grid-page" ref={scrollerRef} style={{ '--grid-cols': COLS } as CSSProperties}>
      <div className="grid-head">
        <div className="grid-eyebrow">{KIND_EYEBROW[kind]}</div>
        <h1 className="grid-h1">{KIND_LABEL[kind]}</h1>
        <div className="grid-sub">{sort === 'all' ? (current?.total ?? 0) : items.length} Titel</div>
      </div>

      <div className="catalog-controls">
        {controls.map((buttons, row) => (
          <div className="filters row-anchor" key={row} data-row={row}>
            {paging && row === gridRowStart - 1 && (
              <span>
                Seite {page + 1} von {Math.ceil(current.total / current.per_page)}
              </span>
            )}
            {buttons.map(({ label, active, run }, col) => (
              <button
                key={label}
                type="button"
                className={
                  'filter' +
                  (active ? ' on' : '') +
                  (focus.region === 'content' && focus.row === row && focus.col === col ? ' is-foc' : '')
                }
                onMouseEnter={(e) => setFocus({ region: 'content', row, col }, e)}
                onClick={run}
              >
                {label}
              </button>
            ))}
          </div>
        ))}
      </div>
      {sort === 'all' && allQuery.isError && <p role="alert">Seite konnte nicht geladen werden.</p>}
      {rows.map((row, ri) => {
        const showLetter = sort === 'all' && letterOf(row[0].title) !== lastLetter
        if (showLetter) lastLetter = letterOf(row[0].title)
        return (
          <div key={ri}>
            {showLetter && <div className="grid-letter">{lastLetter}</div>}
            <div className="grid row-anchor" data-row={gridRowStart + ri}>
              {row.map((item, ci) => (
                <GridPosterCard key={item.url} item={item} kind={kind} rowIndex={gridRowStart + ri} col={ci} />
              ))}
            </div>
          </div>
        )
      })}

      <div style={{ height: 40 }} />
    </div>
  )
}
