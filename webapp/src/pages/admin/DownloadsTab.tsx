// Admin dashboard → Downloads: the download queue that used to be its own
// sidebar tab (QueuePage). Uses the regular /api/queue endpoints.
//
// PC: KPI tiles + a dense table (title, priority, progress, speed, status,
// actions at the row end). TV: the same rows as big D-pad-reachable cards.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  cancelQueueItem,
  clearCompleted,
  getQueue,
  moveQueueItem,
  removeQueueItem,
  type FfmpegProgress,
  type QueueItem,
  type QueueState,
} from '../../api/queue'
import { errorText, formatTime } from './format'
import { Kpi, KpiRow } from './ui'

const STATUS_LABEL: Record<QueueItem['status'], string> = {
  queued: 'Wartend',
  running: 'Lädt herunter',
  completed: 'Fertig',
  failed: 'Fehlgeschlagen',
  cancelled: 'Abgebrochen',
}

const STATUS_CLASS: Record<QueueItem['status'], string> = {
  queued: 'pending',
  running: 'pending',
  completed: 'approved',
  failed: 'denied',
  cancelled: 'revoked',
}

const PRIORITY_LABEL: Record<number, string> = {
  0: 'Ansehen',
  1: 'Vorladen',
  2: 'Manuell',
  3: 'Auto-Sync',
}

type Filter = 'all' | 'active' | 'done' | 'failed'

function progressFor(item: QueueItem, all: QueueState['ffmpeg_progress'] | undefined): FfmpegProgress | null {
  if (!all) return null
  if ('percent' in all) return item.status === 'running' ? (all as FfmpegProgress) : null
  return (all as Record<string, FfmpegProgress>)[String(item.id)] ?? null
}

function parseErrors(item: QueueItem): { url: string | null; error: string }[] {
  try {
    const parsed = JSON.parse(item.errors || '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function DownloadsTab() {
  const queryClient = useQueryClient()
  const [message, setMessage] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const { data } = useQuery({ queryKey: ['queue'], queryFn: getQueue, refetchInterval: 2000 })

  const act = async (fn: () => Promise<unknown>) => {
    setMessage(null)
    try {
      await fn()
    } catch (err) {
      setMessage(errorText(err))
    }
    await queryClient.invalidateQueries({ queryKey: ['queue'] })
  }

  const items = data?.items ?? []
  const running = items.filter((i) => i.status === 'running')
  const queued = items.filter((i) => i.status === 'queued')
  const active = items.filter((i) => i.status === 'queued' || i.status === 'running')
  const finished = items.filter((i) => i.status !== 'queued' && i.status !== 'running')
  const completed = items.filter((i) => i.status === 'completed')
  const failed = items.filter((i) => i.status === 'failed')

  const showActive = filter === 'all' || filter === 'active'
  const shownFinished = filter === 'done' ? completed : filter === 'failed' ? failed : filter === 'all' ? finished : []

  const cancelAll = () => {
    if (!active.length) return
    if (!window.confirm(`${active.length} ${active.length === 1 ? 'aktiven Download' : 'aktive Downloads'} abbrechen?`)) return
    void act(() => Promise.allSettled(active.map((i) => cancelQueueItem(i.id, true))))
  }

  const FILTERS: { id: Filter; label: string; n: number }[] = [
    { id: 'all', label: 'Alle', n: items.length },
    { id: 'active', label: 'Aktiv', n: active.length },
    { id: 'done', label: 'Fertig', n: completed.length },
    { id: 'failed', label: 'Fehler', n: failed.length },
  ]

  const renderItem = (item: QueueItem) => {
    const isActive = item.status === 'queued' || item.status === 'running'
    const progress = progressFor(item, data?.ffmpeg_progress)
    const errors = parseErrors(item)
    const pct =
      item.status === 'completed'
        ? 100
        : item.status === 'running'
          ? Math.max(0, Math.min(100, progress ? progress.percent : (item.progress ?? 0)))
          : 0
    const episode = Math.min(item.current_episode + (item.status === 'running' ? 1 : 0), item.total_episodes)
    const priority = PRIORITY_LABEL[item.priority] ?? `P${item.priority}`
    const speed = progress ? [progress.bandwidth, progress.speed].filter(Boolean).join(' · ') : ''
    return (
      <div key={item.id} className={'adm-row adm-row--dl adm-row--' + item.status}>
        <div className="adm-cell adm-cell--main">
          <span className="adm-cell__title">
            <span className="admin-row__series">{item.title}</span>
            <span className="admin-row__id">
              Folge {episode} / {item.total_episodes}
            </span>
          </span>
          <span className="adm-cell__sub">
            {item.language} · {item.provider}
            <span className="adm-tv-only"> · {priority}</span> · hinzugefügt {formatTime(item.created_at)}
            {item.completed_at && <> · beendet {formatTime(item.completed_at)}</>}
          </span>
          {item.status === 'failed' && errors.length > 0 && (
            <span className="admin-errors__reason">{errors[errors.length - 1].error}</span>
          )}
          {errors.length > 0 && (
            <details className="admin-errors">
              <summary>{errors.length} Fehler</summary>
              {errors.map((e, i) => (
                <div key={i} className="admin-errors__line">
                  {e.url && <span className="admin-errors__url">{e.url}</span>} {e.error}
                </div>
              ))}
            </details>
          )}
        </div>
        <div className="adm-cell adm-cell--prio adm-pc-only">
          <span className="adm-chip">{priority}</span>
        </div>
        <div className="adm-cell adm-cell--progress">
          {item.status === 'running' || item.status === 'completed' ? (
            <>
              <div className="admin-progress" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
                <div className="admin-progress__bar" style={{ width: `${pct}%` }} />
              </div>
              <span className="adm-progress__pct">{Math.round(pct)} %</span>
              {speed && <span className="adm-tv-only adm-progress__speed">{speed}</span>}
            </>
          ) : (
            <span className="adm-dash">—</span>
          )}
        </div>
        <div className="adm-cell adm-cell--speed adm-pc-only">{speed || <span className="adm-dash">–</span>}</div>
        <div className="adm-cell adm-cell--status">
          <span className={'admin-status admin-status--' + STATUS_CLASS[item.status]}>{STATUS_LABEL[item.status]}</span>
        </div>
        <div className="adm-cell adm-cell--act">
          {isActive ? (
            <>
              <button
                type="button"
                className="filter btn-sm adm-sq"
                title="Nach oben"
                aria-label={`${item.title} nach oben`}
                onClick={() => act(() => moveQueueItem(item.id, 'up'))}
              >
                ↑
              </button>
              <button
                type="button"
                className="filter btn-sm adm-sq"
                title="Nach unten"
                aria-label={`${item.title} nach unten`}
                onClick={() => act(() => moveQueueItem(item.id, 'down'))}
              >
                ↓
              </button>
              <button
                type="button"
                className="filter btn-sm admin-danger"
                aria-label={`${item.title} abbrechen`}
                onClick={() => act(() => cancelQueueItem(item.id, true))}
              >
                Abbrechen
              </button>
            </>
          ) : (
            <button type="button" className="filter btn-sm" aria-label={`${item.title} entfernen`} onClick={() => act(() => removeQueueItem(item.id))}>
              Entfernen
            </button>
          )}
        </div>
      </div>
    )
  }

  const head = (
    <div className="adm-thead adm-thead--dl" aria-hidden="true">
      <span>Titel / Folge</span>
      <span>Priorität</span>
      <span>Fortschritt</span>
      <span>Tempo</span>
      <span>Status</span>
      <span>Aktionen</span>
    </div>
  )

  return (
    <>
      <KpiRow>
        <Kpi label="Aktiv" value={running.length} sub="Laden gerade" tone="accent" />
        <Kpi label="Wartend" value={queued.length} sub="In der Warteschlange" tone="gold" />
        <Kpi label="Fertig" value={completed.length} sub="Abgeschlossen" tone="ok" />
        <Kpi label="Fehler" value={failed.length} sub={failed.length ? 'Zum Prüfen unten' : 'Alles in Ordnung'} tone={failed.length ? 'bad' : undefined} />
      </KpiRow>

      {message && (
        <div className="admin-message" role="alert">
          {message}
        </div>
      )}

      <div className="admin-toolbar adm-queue-bar">
        <div className="admin-segment" role="group" aria-label="Filter">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={'filter btn-sm' + (filter === f.id ? ' on' : '')}
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
            >
              {f.label} ({f.n})
            </button>
          ))}
        </div>
        <div className="adm-queue-bar__bulk">
          {active.length > 0 && (
            <button type="button" className="filter btn-sm admin-danger" onClick={cancelAll}>
              Alle abbrechen
            </button>
          )}
          {finished.length > 0 && (
            <button type="button" className="filter btn-sm" onClick={() => act(clearCompleted)}>
              Fertige entfernen
            </button>
          )}
        </div>
      </div>

      {showActive && (
        <>
          <div className="section-head">
            <div className="section-title">
              <span className="bar" />
              Aktiv ({active.length})
            </div>
          </div>
          <div className="adm-table adm-table--dl">
            {active.length > 0 && head}
            {active.length ? active.map(renderItem) : <div className="admin-empty">{data ? 'Keine aktiven Downloads.' : 'Lädt …'}</div>}
          </div>
        </>
      )}

      {filter !== 'active' && (
        <>
          <div className="section-head">
            <div className="section-title">
              <span className="bar" />
              {filter === 'failed' ? 'Fehlgeschlagen' : filter === 'done' ? 'Fertig' : 'Abgeschlossen'} ({shownFinished.length})
            </div>
          </div>
          <div className="adm-table adm-table--dl">
            {shownFinished.length > 0 && head}
            {shownFinished.length ? (
              shownFinished.map(renderItem)
            ) : (
              <div className="admin-empty">{filter === 'failed' ? 'Keine Fehler.' : 'Noch nichts abgeschlossen.'}</div>
            )}
          </div>
        </>
      )}
    </>
  )
}
