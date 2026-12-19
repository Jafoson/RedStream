import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { getPopularAnimes } from '../../api/browse'
import { search, type SearchResult, type SearchSite } from '../../api/search'
import { addToWatchlist, getWatchlistEnriched, removeFromWatchlist } from '../../api/watchlist'
import { ErrorBox, Poster, Skel, StateBox, TopBar, openSeries, useMToast } from '../components'
import { splitMatch } from '../format'
import { MIcon } from '../icons'

const SITES: { site: SearchSite; label: string }[] = [
  { site: 'aniworld', label: 'Anime' },
  { site: 'sto', label: 'Serien' },
  { site: 'megakino', label: 'Filme' },
]

const HISTORY_KEY = 'rstv_m_search_history'
const HISTORY_MAX = 8
const MIN_CHARS = 2

function loadHistory(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, HISTORY_MAX) : []
  } catch {
    return []
  }
}

function storeHistory(list: string[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list))
  } catch {
    // private mode — history just isn't kept
  }
}

export function SearchScreen() {
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [site, setSite] = useState<SearchSite>('aniworld')
  const [history, setHistory] = useState(loadHistory)
  const [focused, setFocused] = useState(false)

  // Live search: settle 350 ms after the last keystroke.
  useEffect(() => {
    const t = text.trim()
    const id = setTimeout(() => setQuery(t.length >= MIN_CHARS ? t : ''), 350)
    return () => clearTimeout(id)
  }, [text])

  // All three catalogs are searched so the type chips can show their counts.
  const results = useQueries({
    queries: SITES.map((s) => ({
      queryKey: ['m-search', s.site, query],
      queryFn: () => search(query, s.site),
      enabled: query !== '',
      staleTime: 60_000,
    })),
  })
  const current = results[SITES.findIndex((s) => s.site === site)]
  const trend = useQuery({ queryKey: ['m-rail', 'popular-animes'], queryFn: getPopularAnimes, staleTime: 5 * 60_000 })
  const trendTitles = (trend.data ?? []).slice(0, 6).map((t) => t.title)

  const remember = (term: string) => {
    const t = term.trim()
    if (t.length < MIN_CHARS) return
    const next = [t, ...history.filter((h) => h.toLowerCase() !== t.toLowerCase())].slice(0, HISTORY_MAX)
    setHistory(next)
    storeHistory(next)
  }
  const dropHistory = (term?: string) => {
    const next = term ? history.filter((h) => h !== term) : []
    setHistory(next)
    storeHistory(next)
  }
  const apply = (term: string) => {
    setText(term)
    setQuery(term.trim())
    remember(term)
  }

  const typing = text.trim().length >= MIN_CHARS
  const settling = typing && query !== text.trim()
  const showStart = !typing

  return (
    <>
      <TopBar title="Suche" />
      <div className="m-scroll">
        <form
          className={'m-search' + (focused ? ' focus' : '')}
          role="search"
          onSubmit={(e) => {
            e.preventDefault()
            apply(text)
            ;(document.activeElement as HTMLElement | null)?.blur()
          }}
        >
          <MIcon name="search" className="m-muted" />
          <input
            type="search"
            enterKeyHint="search"
            aria-label="Titel suchen"
            placeholder="Titel suchen…"
            value={text}
            autoCorrect="off"
            autoCapitalize="off"
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={(e) => setText(e.target.value)}
          />
          {text && (
            <button type="button" className="m-icon-btn m-search__clear" aria-label="Eingabe löschen" onClick={() => setText('')}>
              <MIcon name="cancelCircle" size={20} />
            </button>
          )}
        </form>

        {showStart && (
          <>
            {history.length > 0 && (
              <>
                <h3 className="m-sub">
                  Zuletzt gesucht
                  <button type="button" className="m-sub__act" onClick={() => dropHistory()}>
                    Alle löschen
                  </button>
                </h3>
                <ul className="m-history">
                  {history.map((h) => (
                    <li key={h}>
                      <button type="button" className="m-history__main" onClick={() => apply(h)}>
                        <MIcon name="history" size={20} className="m-muted" />
                        <span>{h}</span>
                      </button>
                      <button type="button" className="m-icon-btn" aria-label={`„${h}“ aus dem Verlauf entfernen`} onClick={() => dropHistory(h)}>
                        <MIcon name="close" size={20} />
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {trendTitles.length > 0 && (
              <>
                <h3 className="m-sub">Gerade beliebt</h3>
                <div className="m-chips m-chips--wrap">
                  {trendTitles.map((t) => (
                    <button key={t} type="button" className="m-chip" onClick={() => apply(t)}>
                      {t}
                    </button>
                  ))}
                </div>
              </>
            )}
            {history.length === 0 && trendTitles.length === 0 && (
              <StateBox icon="search" title="Was möchtest du sehen?" text="Gib mindestens zwei Buchstaben ein – die Treffer erscheinen beim Tippen." />
            )}
          </>
        )}

        {typing && (
          <>
            <div className="m-chips" role="tablist" aria-label="Kategorie">
              {SITES.map((s, i) => {
                const n = results[i].data?.length
                return (
                  <button
                    key={s.site}
                    type="button"
                    role="tab"
                    aria-selected={site === s.site}
                    className={'m-chip' + (site === s.site ? ' active' : '')}
                    onClick={() => setSite(s.site)}
                  >
                    {s.label}
                    {n !== undefined && <span className="m-chip__n">{n}</span>}
                  </button>
                )
              })}
            </div>

            {(settling || current.isFetching) && !current.data && <ResultSkeleton />}
            {current.isError && !current.data && (
              <ErrorBox title="Suche fehlgeschlagen" message={String((current.error as Error).message)} onRetry={() => current.refetch()} />
            )}
            {current.data && current.data.length > 0 && (
              <ul className="m-results">
                {current.data.map((r) => (
                  <ResultRow key={r.url} result={r} term={query} siteLabel={SITES.find((s) => s.site === site)!.label} onOpen={() => remember(query)} />
                ))}
              </ul>
            )}
            {current.data && current.data.length === 0 && !settling && (
              <StateBox icon="search" title={`Keine Treffer für „${query}“`} text="Prüfe die Schreibweise oder versuche eine andere Kategorie.">
                <div className="m-chips m-chips--wrap m-chips--center">
                  {SITES.map((s, i) =>
                    s.site !== site && (results[i].data?.length ?? 0) > 0 ? (
                      <button key={s.site} type="button" className="m-chip accent" onClick={() => setSite(s.site)}>
                        {results[i].data!.length} in {s.label}
                      </button>
                    ) : null,
                  )}
                  {trendTitles.slice(0, 3).map((t) => (
                    <button key={t} type="button" className="m-chip" onClick={() => apply(t)}>
                      {t}
                    </button>
                  ))}
                </div>
              </StateBox>
            )}
          </>
        )}
      </div>
    </>
  )
}

function ResultSkeleton() {
  return (
    <div className="m-results" aria-busy="true" aria-label="Lädt">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="m-res">
          <Skel className="m-res__poster" />
          <div className="m-res__tx">
            <Skel className="m-sk--line" />
            <Skel className="m-sk--line m-sk--short" />
          </div>
        </div>
      ))}
    </div>
  )
}

function ResultRow({ result, term, siteLabel, onOpen }: { result: SearchResult; term: string; siteLabel: string; onOpen: () => void }) {
  const navigate = useNavigate()
  const toast = useMToast()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['m-watchlist'], queryFn: getWatchlistEnriched, staleTime: 60_000 })
  const inList = (list.data ?? []).some((i) => i.url === result.url)
  const [a, b, c] = splitMatch(result.title, term)
  const toggle = async () => {
    try {
      if (inList) await removeFromWatchlist(result.url)
      else await addToWatchlist(result.url, result.title, result.poster_url)
      qc.invalidateQueries({ queryKey: ['m-watchlist'] })
      qc.setQueryData(['m-inlist', result.url], !inList)
      toast(inList ? 'Von deiner Liste entfernt' : 'Zu deiner Liste hinzugefügt')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    }
  }
  return (
    <li className="m-res">
      <button
        type="button"
        className="m-res__main"
        onClick={() => {
          onOpen()
          openSeries(navigate, result.url, result.title)
        }}
      >
        <Poster title={result.title} image={result.poster_url} className="m-res__poster" />
        <span className="m-res__tx">
          <strong>
            {a}
            {b && <mark>{b}</mark>}
            {c}
          </strong>
          <span>
            <span className="m-tag">{siteLabel}</span>
          </span>
        </span>
      </button>
      <button
        type="button"
        className={'m-icon-btn' + (inList ? ' m-accent' : '')}
        aria-label={inList ? 'Von Meine Liste entfernen' : 'Zu Meine Liste hinzufügen'}
        aria-pressed={inList}
        onClick={toggle}
      >
        <MIcon name={inList ? 'bookmark' : 'bookmarkOutline'} />
      </button>
    </li>
  )
}
