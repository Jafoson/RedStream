import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { search, type SearchResult, type SearchSite } from '../api/search'
import { getPopularAnimes } from '../api/browse'
import { PosterCard } from '../components/common/PosterCard'
import { goToDetail } from '../navigation/detailLink'
import { useCellFocus, useFocusEngine, useRegisterNav } from '../tv/FocusEngine'
import { useAutoScrollRow } from '../tv/alignRow'
import { useGridColumns } from '../tv/useGridColumns'
import { chunk } from '../tv/gridColumns'
import { Icon } from '../components/layout/icons'
import { useFormFactor } from '../styles/useFormFactor'
import './SearchPage.css'

const KEYS = ['abcdef', 'ghijkl', 'mnopqr', 'stuvwx', 'yzäöüß', '123456', '7890.-'].map((line) => [...line])
KEYS.push(['Leerzeichen', '⌫', 'Leeren'])
const HISTORY = 'redstream.search.recent'
function readRecent(): string[] {
  try {
    const values = JSON.parse(localStorage.getItem(HISTORY) || '[]')
    return Array.isArray(values) ? values.filter((v) => typeof v === 'string').slice(0, 5) : []
  } catch {
    return []
  }
}

type Category = 'all' | 'series' | 'anime' | 'movies'
const CATEGORIES: { id: Category; label: string }[] = [
  { id: 'all', label: 'Alle' },
  { id: 'series', label: 'Serien' },
  { id: 'anime', label: 'Anime' },
  { id: 'movies', label: 'Filme' },
]
const CATEGORY_SITE: Record<Category, SearchSite | null> = {
  all: null,
  series: 'sto',
  anime: 'aniworld',
  movies: 'megakino',
}
function dedupeByTitle(items: SearchResult[]): SearchResult[] {
  const seen = new Set<string>()
  const out: SearchResult[] = []
  for (const item of items) {
    const key = item.title.trim().toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

function ResultCard({ item, rowIndex, col }: { item: SearchResult; rowIndex: number; col: number }) {
  const navigate = useNavigate()
  const { isFocused, onHover } = useCellFocus(rowIndex, col)
  return (
    <PosterCard
      title={item.title}
      posterUrl={item.poster_url}
      focused={isFocused}
      onHover={onHover}
      onClick={() => goToDetail(navigate, item.url, item.title, item.poster_url)}
    />
  )
}

export function SearchPage() {
  const navigate = useNavigate()
  const { focus, setFocus } = useFocusEngine()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const form = useFormFactor()
  const tv = form === 'tv'
  const [recent, setRecent] = useState(readRecent)
  const COLS = Math.max(2, useGridColumns() - (tv ? 2 : form === 'pc' && recent.length ? 1 : 0))
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [category, setCategory] = useState<Category>('all')

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 400)
    return () => clearTimeout(t)
  }, [query])

  const results = useQuery({
    queryKey: ['search', debounced, category],
    queryFn: async () => {
      const site = CATEGORY_SITE[category]
      if (site) return search(debounced, site)
      const [aniworld, sto, megakino] = await Promise.all([
        search(debounced, 'aniworld'),
        search(debounced, 'sto'),
        search(debounced, 'megakino'),
      ])
      return dedupeByTitle([...aniworld, ...sto, ...megakino])
    },
    enabled: debounced.length > 0,
  })

  const seed = useQuery({ queryKey: ['browse', 'popular-animes'], queryFn: getPopularAnimes, enabled: !debounced })
  const list = useMemo(() => (debounced ? results.data : seed.data) ?? [], [debounced, results.data, seed.data])
  const best = form === 'pc' && debounced ? list[0] : undefined
  const rows = useMemo(() => chunk(best ? list.slice(1) : list, COLS), [best, list, COLS])
  const keys = tv ? KEYS : []
  const history = form === 'pc' ? recent : []
  const start = 1 + Number(!!history.length) + Number(!!best)
  const lengths = Array.from(
    { length: Math.max(keys.length, rows.length) },
    (_, i) => (keys[i]?.length ?? 0) + (rows[i]?.length ?? 0),
  )
  function typeKey(key: string) {
    setQuery((q) => (key === '⌫' ? q.slice(0, -1) : key === 'Leeren' ? '' : q + (key === 'Leerzeichen' ? ' ' : key)))
  }
  function remember() {
    if (!debounced || form !== 'pc') return
    const values = [debounced, ...recent.filter((v) => v !== debounced)].slice(0, 5)
    setRecent(values)
    try {
      localStorage.setItem(HISTORY, JSON.stringify(values))
    } catch {
      /* private browsing */
    }
  }
  useRegisterNav(
    [CATEGORIES.length, ...(history.length ? [history.length] : []), ...(best ? [1] : []), ...lengths],
    (row, col) => {
      if (!row) return setCategory(CATEGORIES[col].id)
      if (history.length && row === 1) return setQuery(history[col])
      const index = row - start
      const key = keys[index]?.[col]
      if (key) return typeKey(key)
      const item = index < 0 ? best : rows[index]?.[col - (keys[index]?.length ?? 0)]
      if (item) {
        remember()
        goToDetail(navigate, item.url, item.title, item.poster_url)
      }
    },
    [category, list, COLS, form, debounced, recent],
  )
  useAutoScrollRow(scrollerRef)
  const focused = (row: number, col: number) => focus.region === 'content' && focus.row === row && focus.col === col
  useEffect(() => {
    if (
      tv &&
      focus.origin === 'keyboard' &&
      focus.region === 'content' &&
      focus.row <= KEYS.length &&
      focus.col < KEYS[focus.row - 1]?.length
    ) {
      scrollerRef.current?.scrollTo({ top: 0 })
    }
  }, [tv, focus])

  // The query <input> keeps native DOM focus (autoFocus) independently of
  // the D-pad's logical row/col — otherwise Left/Right would forever move
  // the text cursor instead of navigating results, since FocusEngine
  // deliberately leaves Left/Right alone while a real text input is
  // focused (so you can still edit what you typed). Once the D-pad moves
  // past the category-pill row into the results grid, blur it so Left/Right
  // reach the grid normally.
  useEffect(() => {
    if (focus.region === 'content' && focus.row > 0) {
      inputRef.current?.blur()
    }
  }, [focus.region, focus.row])

  return (
    <div className="scroller" ref={scrollerRef} style={{ '--grid-cols': COLS } as CSSProperties}>
      <div className="search-wrap">
        <div className="filters" style={{ padding: '0 0 20px', justifyContent: 'center' }}>
          <div className="row-anchor" data-row="0" style={{ display: 'flex', gap: 11 }}>
            {CATEGORIES.map((c, i) => {
              const f = focus.region === 'content' && focus.row === 0 && focus.col === i
              return (
                <button
                  key={c.id}
                  type="button"
                  className={'filter' + (category === c.id ? ' on' : '') + (f ? ' is-foc' : '')}
                  onMouseEnter={(e) => setFocus({ region: 'content', row: 0, col: i }, e)}
                  onClick={() => setCategory(c.id)}
                >
                  {c.label}
                </button>
              )
            })}
          </div>
        </div>

        <div className="kb-query" onClick={() => inputRef.current?.focus()}>
          <Icon name="search" w={28} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Titel oder Genre suchen"
            aria-label="Titel oder Genre suchen"
            autoFocus={!tv}
            onKeyDown={(e) => {
              if (e.key === 'Enter') remember()
            }}
          />
        </div>
      </div>

      <div className="search-layout">
        {tv && (
          <aside className="search-keys">
            {keys.map((line, i) => (
              <div key={i} data-row={rows[i] ? undefined : i + start}>
                {line.map((key, col) => (
                  <button
                    key={key}
                    aria-label={key === '⌫' ? 'Letztes Zeichen löschen' : key}
                    className={focused(i + start, col) ? 'is-foc' : ''}
                    onMouseEnter={(e) => setFocus({ region: 'content', row: i + start, col }, e)}
                    onClick={() => typeKey(key)}
                  >
                    {key}
                  </button>
                ))}
              </div>
            ))}
          </aside>
        )}
        {!!history.length && (
          <aside className="search-history" data-row="1">
            <h2>Zuletzt gesucht</h2>
            {history.map((term, i) => (
              <button
                key={term}
                className={focused(1, i) ? 'is-foc' : ''}
                onMouseEnter={(e) => setFocus({ region: 'content', row: 1, col: i }, e)}
                onClick={() => setQuery(term)}
              >
                {term}
              </button>
            ))}
          </aside>
        )}
        <section className="search-matches">
          {best && (
            <button
              data-row={start - 1}
              className={'search-best' + (focused(start - 1, 0) ? ' is-foc' : '')}
              onMouseEnter={(e) => setFocus({ region: 'content', row: start - 1, col: 0 }, e)}
              onClick={() => {
                remember()
                goToDetail(navigate, best.url, best.title, best.poster_url)
              }}
            >
              {best.poster_url && <img src={best.poster_url} alt="" />}
              <span>
                <small>Bester Treffer</small>
                {best.title}
              </span>
            </button>
          )}
          <div className="results-head" aria-live="polite">
            <span className="rc">{debounced ? 'Ergebnisse' : 'Beliebte Titel'}</span>
            <span className="rn">{list.length} Titel</span>
          </div>

          {debounced && results.isFetching ? (
            <div className="search-empty">Suche läuft …</div>
          ) : debounced && results.isError ? (
            <div className="search-empty">Suche fehlgeschlagen</div>
          ) : debounced && list.length === 0 ? (
            <div className="search-empty">
              <Icon name="search" w={60} />
              <div className="big">Keine Treffer für „{debounced}"</div>
              <div>Versuch einen anderen Titel oder ein Genre.</div>
            </div>
          ) : (
            rows.map((row, ri) => (
              <div className="results-grid row-anchor" data-row={ri + start} onClickCapture={remember} key={ri}>
                {row.map((item, ci) => (
                  <ResultCard key={item.url} item={item} rowIndex={ri + start} col={ci + (keys[ri]?.length ?? 0)} />
                ))}
              </div>
            ))
          )}
        </section>
      </div>
    </div>
  )
}
