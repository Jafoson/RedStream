// Admin dashboard → Bibliothek: what's on disk and how much space it takes,
// with deletion per episode / season / title to free space. Replaces the old
// LibraryPage sidebar tab; uses the regular /api/library endpoints.
import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  deleteFromLibrary,
  getLibrary,
  getStorageStats,
  type DeleteFromLibraryInput,
  type LibraryLocation,
  type LibraryTitle,
} from '../../api/library'
import { useExpandedSet } from '../../hooks/useExpandedSet'
import { errorText, formatBytes } from './format'
import { Kpi, KpiRow, SortControl } from './ui'

type SortKey = 'size' | 'name' | 'episodes'

const SORTS: { value: SortKey; label: string }[] = [
  { value: 'size', label: 'Größte zuerst' },
  { value: 'name', label: 'Name A–Z' },
  { value: 'episodes', label: 'Meiste Folgen' },
]

interface Entry {
  key: string
  location: LibraryLocation
  title: LibraryTitle
}

// "Frieren (2023) [imdbid-tt22248376]" -> "Frieren (2023)"
function displayName(folder: string): string {
  return folder.replace(/\s*\[[^\]]*\]\s*$/, '').trim() || folder
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

function seasonSize(files: LibraryTitle['seasons'][string]): number {
  return files.reduce((sum, f) => sum + (f.size || 0), 0)
}

export function LibraryTab() {
  const queryClient = useQueryClient()
  const library = useQuery({ queryKey: ['library'], queryFn: getLibrary })
  const storage = useQuery({ queryKey: ['storage-stats'], queryFn: getStorageStats })
  const { isExpanded, toggle } = useExpandedSet()
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<SortKey>('size')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const entries = useMemo<Entry[]>(() => {
    const all = (library.data?.locations ?? []).flatMap((location) =>
      location.titles.map((title) => ({ key: `${location.label}:${title.folder}`, location, title })),
    )
    const needle = search.trim().toLowerCase()
    const filtered = needle ? all.filter((e) => e.title.folder.toLowerCase().includes(needle)) : all
    return [...filtered].sort((a, b) => {
      if (sort === 'size') return b.title.total_size - a.title.total_size
      if (sort === 'episodes') return b.title.total_episodes - a.title.total_episodes
      return displayName(a.title.folder).localeCompare(displayName(b.title.folder), 'de')
    })
  }, [library.data, search, sort])

  const totals = useMemo(() => {
    const titles = (library.data?.locations ?? []).flatMap((l) => l.titles)
    const largest = titles.reduce<LibraryTitle | null>((m, t) => (!m || t.total_size > m.total_size ? t : m), null)
    return {
      titles: titles.length,
      episodes: titles.reduce((n, t) => n + t.total_episodes, 0),
      bytes: titles.reduce((n, t) => n + t.total_size, 0),
      largest: largest?.total_size ?? 0,
      largestName: largest ? displayName(largest.folder) : null,
    }
  }, [library.data])

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['library'] }),
      queryClient.invalidateQueries({ queryKey: ['storage-stats'] }),
    ])

  const remove = async (input: DeleteFromLibraryInput, what: string, bytes: number) => {
    if (!window.confirm(`${what} löschen? Das gibt etwa ${formatBytes(bytes)} frei und lässt sich nicht rückgängig machen.`)) return
    setBusy(true)
    setMessage(null)
    try {
      await deleteFromLibrary(input)
      setMessage({ text: `${what} gelöscht – etwa ${formatBytes(bytes)} freigegeben.`, error: false })
      await refresh()
    } catch (err) {
      setMessage({ text: errorText(err), error: true })
    } finally {
      setBusy(false)
    }
  }

  // Selection: only titles that still exist count (a delete or refresh drops them).
  const allKeys = useMemo(() => new Set(entries.map((e) => e.key)), [entries])
  const selectedEntries = entries.filter((e) => selected.has(e.key))
  const selectedBytes = selectedEntries.reduce((n, e) => n + e.title.total_size, 0)

  const toggleSelect = (key: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const removeSelected = async () => {
    if (!selectedEntries.length) return
    if (
      !window.confirm(
        `${plural(selectedEntries.length, 'Titel', 'Titel')} komplett löschen? Das gibt etwa ${formatBytes(selectedBytes)} frei und lässt sich nicht rückgängig machen.`,
      )
    )
      return
    setBusy(true)
    setMessage(null)
    let done = 0
    const failed: string[] = []
    for (const { location, title } of selectedEntries) {
      try {
        await deleteFromLibrary({ folder: title.folder, custom_path_id: location.custom_path_id })
        done += 1
      } catch (err) {
        failed.push(`${displayName(title.folder)}: ${errorText(err)}`)
      }
    }
    setSelected(new Set())
    setMessage({
      text: `${plural(done, 'Titel', 'Titel')} gelöscht${failed.length ? ` · ${failed.length} fehlgeschlagen (${failed.join('; ')})` : ''}.`,
      error: failed.length > 0,
    })
    await refresh()
    setBusy(false)
  }

  const multiLocation = (library.data?.locations.length ?? 0) > 1
  const visibleSelected = [...selected].filter((k) => allKeys.has(k)).length

  return (
    <>
      <div className="admin-storage">
        {storage.data?.roots.map((root) => {
          const used = root.disk_total_bytes > 0 ? root.disk_used_bytes / root.disk_total_bytes : 0
          const ours = root.disk_total_bytes > 0 ? root.downloads_bytes / root.disk_total_bytes : 0
          return (
            <div key={root.label} className="admin-storage__card panel">
              <div className="admin-storage__head">
                <span className="admin-storage__eyebrow">Speicherplatz</span>
                <span className="admin-storage__label">{root.label}</span>
                <span className="admin-muted">{root.path}</span>
                <span className="admin-storage__free">Frei {formatBytes(root.disk_free_bytes)}</span>
              </div>
              <div
                className="admin-storage__bar"
                role="img"
                aria-label={`Belegt ${Math.round(used * 100)} %, davon RedStream ${formatBytes(root.downloads_bytes)}`}
              >
                <div className="admin-storage__used" style={{ width: `${used * 100}%` }} />
                <div className="admin-storage__ours" style={{ width: `${ours * 100}%` }} />
              </div>
              <div className="admin-storage__stats">
                <span><i className="admin-dot admin-dot--ours" /> RedStream {formatBytes(root.downloads_bytes)}</span>
                <span><i className="admin-dot admin-dot--used" /> Belegt {formatBytes(root.disk_used_bytes)} von {formatBytes(root.disk_total_bytes)}</span>
              </div>
            </div>
          )
        })}
        <KpiRow>
          <Kpi label="Titel" value={totals.titles} sub={`${totals.episodes} Folgen`} />
          <Kpi label="Gesamt" value={formatBytes(totals.bytes)} sub="Belegt durch Downloads" tone="accent" />
          <Kpi label="Größter Titel" value={formatBytes(totals.largest)} sub={totals.largestName ?? '—'} tone="gold" />
          <Kpi label="Auswahl" value={visibleSelected} sub={visibleSelected ? formatBytes(selectedBytes) : 'nichts markiert'} />
        </KpiRow>
      </div>

      {message && (
        <div className={'admin-message' + (message.error ? '' : ' admin-message--ok')} role="status">
          {message.text}
        </div>
      )}

      <div className="admin-toolbar">
        <input
          className="text-input admin-search"
          type="search"
          placeholder="In Bibliothek suchen…"
          aria-label="Bibliothek durchsuchen"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <SortControl value={sort} options={SORTS} onChange={setSort} />
        <button type="button" className="filter btn-sm" onClick={() => refresh()}>
          Aktualisieren
        </button>
        {visibleSelected > 0 && (
          <button type="button" className="filter btn-sm admin-danger adm-pc-only" disabled={busy} onClick={removeSelected}>
            Auswahl löschen ({visibleSelected} · {formatBytes(selectedBytes)})
          </button>
        )}
      </div>

      <div className="adm-table adm-table--lib">
        {entries.length > 0 && (
          <div className="adm-thead adm-thead--lib" aria-hidden="true">
            <span />
            <span>Titel</span>
            <span>Umfang</span>
            <span>Größe</span>
            <span>Aktion</span>
          </div>
        )}
        {entries.map(({ key, location, title }) => {
          const open = isExpanded(key)
          const share = totals.largest > 0 ? title.total_size / totals.largest : 0
          const base: DeleteFromLibraryInput = { folder: title.folder, custom_path_id: location.custom_path_id }
          const name = displayName(title.folder)
          const seasonCount = Object.keys(title.seasons).length
          return (
            <div key={key} className={'adm-tree' + (selected.has(key) ? ' adm-tree--selected' : '') + (open ? ' adm-tree--open' : '')}>
              <div className="adm-tree__title">
                <label className="admin-check adm-pc-only">
                  <input type="checkbox" checked={selected.has(key)} disabled={busy} onChange={() => toggleSelect(key)} aria-label={`${name} auswählen`} />
                </label>
                <button
                  type="button"
                  className="adm-tree__head"
                  onClick={() => toggle(key)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight' && !open) toggle(key)
                    else if (e.key === 'ArrowLeft' && open) toggle(key)
                  }}
                  aria-expanded={open}
                  aria-label={`${name}, ${plural(seasonCount, 'Staffel', 'Staffeln')} ${open ? 'einklappen' : 'ausklappen'}`}
                >
                  <span className="admin-lib__chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
                  <span className="adm-tree__name">{name}</span>
                  <span className="adm-tree__meta">
                    {plural(title.total_episodes, 'Folge', 'Folgen')} · {plural(seasonCount, 'Staffel', 'Staffeln')}
                    {multiLocation && <> · {location.label}</>}
                  </span>
                  <span className="adm-tree__size">{formatBytes(title.total_size)}</span>
                </button>
                <button
                  type="button"
                  className="filter btn-sm admin-danger adm-tree__del"
                  disabled={busy}
                  aria-label={`${name} komplett löschen`}
                  onClick={() => remove(base, `„${name}“ komplett`, title.total_size)}
                >
                  Löschen
                </button>
              </div>
              <div className="admin-progress admin-lib__share">
                <div className="admin-progress__bar" style={{ width: `${share * 100}%` }} />
              </div>
              {open && (
                <div className="admin-lib__body">
                  {Object.entries(title.seasons)
                    .sort(([a], [b]) => Number(a) - Number(b))
                    .map(([season, files]) => {
                      const size = seasonSize(files)
                      return (
                        <div key={season} className="admin-lib__season">
                          <div className="admin-lib__season-head">
                            <span className="admin-lib__season-title">Staffel {season}</span>
                            <span className="admin-muted">
                              {plural(files.length, 'Folge', 'Folgen')} · {formatBytes(size)}
                            </span>
                            <div className="admin-progress admin-lib__season-share">
                              <div className="admin-progress__bar" style={{ width: `${title.total_size > 0 ? (size / title.total_size) * 100 : 0}%` }} />
                            </div>
                            <button
                              type="button"
                              className="filter btn-sm admin-danger"
                              disabled={busy}
                              onClick={() => remove({ ...base, season: Number(season) }, `„${name}“ Staffel ${season}`, size)}
                            >
                              Staffel löschen
                            </button>
                          </div>
                          <div className="admin-lib__episodes">
                            {[...files]
                              .sort((a, b) => a.episode - b.episode)
                              .map((f) => (
                                <div key={f.file} className="admin-lib__episode">
                                  <span>Folge {f.episode}</span>
                                  <span className="admin-muted">{formatBytes(f.size)}</span>
                                  <button
                                    type="button"
                                    className="filter btn-sm admin-danger"
                                    disabled={busy}
                                    aria-label={`Folge ${f.episode} von ${name} Staffel ${season} löschen`}
                                    onClick={() =>
                                      remove(
                                        { ...base, season: Number(season), episode: f.episode },
                                        `„${name}“ S${String(season).padStart(2, '0')}E${String(f.episode).padStart(2, '0')}`,
                                        f.size,
                                      )
                                    }
                                  >
                                    Löschen
                                  </button>
                                </div>
                              ))}
                          </div>
                        </div>
                      )
                    })}
                </div>
              )}
            </div>
          )
        })}
        {!library.isLoading && entries.length === 0 && (
          <div className="admin-empty">{search ? 'Nichts gefunden.' : 'Noch keine Downloads vorhanden.'}</div>
        )}
        {library.isLoading && <div className="admin-empty">Lädt …</div>}
      </div>
    </>
  )
}
