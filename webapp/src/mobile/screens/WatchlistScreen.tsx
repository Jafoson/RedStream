import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getWatchlistEnriched, removeFromWatchlist } from '../../api/watchlist'
import { ErrorBox, GridSkeleton, PosterCard, StateBox, TopBar, openSeries, useMToast } from '../components'
import { MIcon } from '../icons'

type Filter = 'all' | 'new'

export function WatchlistScreen() {
  const navigate = useNavigate()
  const toast = useMToast()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['m-watchlist'], queryFn: getWatchlistEnriched, refetchOnMount: 'always' })
  const [filter, setFilter] = useState<Filter>('all')
  const [editing, setEditing] = useState(false)

  const all = q.data ?? []
  const newCount = all.filter((i) => i.new_content).length
  const items = filter === 'new' ? all.filter((i) => i.new_content) : all

  const remove = async (url: string, title: string) => {
    try {
      await removeFromWatchlist(url)
      qc.setQueryData(['m-inlist', url], false)
      await qc.invalidateQueries({ queryKey: ['m-watchlist'] })
      toast(`„${title}“ von deiner Liste entfernt`)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <>
      <TopBar
        title="Meine Liste"
        action={
          all.length > 0 ? (
            <button type="button" className="m-textbtn" onClick={() => setEditing((v) => !v)}>
              {editing ? 'Fertig' : 'Bearbeiten'}
            </button>
          ) : undefined
        }
      />
      <div className="m-scroll">
        {all.length > 0 && (
          <div className="m-segmented" role="tablist">
            <button type="button" role="tab" aria-selected={filter === 'all'} className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>
              Alle ({all.length})
            </button>
            <button type="button" role="tab" aria-selected={filter === 'new'} className={filter === 'new' ? 'active' : ''} onClick={() => setFilter('new')}>
              Neue Folgen{newCount > 0 ? ` (${newCount})` : ''}
            </button>
          </div>
        )}

        {q.isLoading && <GridSkeleton cols={2} rows={3} />}
        {q.isError && <ErrorBox title="Liste nicht erreichbar" message={String((q.error as Error).message)} onRetry={() => q.refetch()} />}

        {q.data && all.length === 0 && (
          <StateBox
            icon="bookmarkOutline"
            title="Deine Liste ist noch leer"
            text="Merke dir Serien, Anime und Filme mit dem Lesezeichen auf der Seite eines Titels – neue Folgen siehst du hier sofort."
            action={{ label: 'Entdecken', icon: 'explore', onClick: () => navigate('/?tab=entdecken') }}
          />
        )}
        {q.data && all.length > 0 && items.length === 0 && (
          <StateBox icon="check" title="Keine neuen Folgen" text="Alles gesehen – sobald etwas Neues erscheint, steht es hier." action={{ label: 'Alle anzeigen', onClick: () => setFilter('all') }} />
        )}

        {items.length > 0 && (
          <div className="m-grid m-grid--2">
            {items.map((it) => (
              <div key={it.url} className="m-tile">
                <PosterCard
                  title={it.title}
                  image={it.poster_url}
                  badge={it.new_content ? 'Neue Folge' : undefined}
                  onClick={() => openSeries(navigate, it.url, it.title)}
                />
                {editing && (
                  <button type="button" className="m-tile__remove" aria-label={`${it.title} von der Liste entfernen`} onClick={() => remove(it.url, it.title)}>
                    <MIcon name="trash" size={22} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}
