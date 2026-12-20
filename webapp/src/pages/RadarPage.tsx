import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch, getActiveProfileId } from '../api/client'
import { Icon } from '../components/layout/icons'
import { detailPath } from '../navigation/detailLink'
import { useFocusEngine, useRegisterNav } from '../tv/FocusEngine'
import { useAutoScrollRow } from '../tv/alignRow'
import { useFormFactor } from '../styles/useFormFactor'
import './RadarPage.css'

type Event = {
  id: string
  date: string
  title: string
  kind: 'series' | 'movie' | 'anime'
  label: string
  status: string
  url: string
  poster: string
  premiere: boolean
  follow?: string
  message?: string
  catalog?: boolean
}

const views = ['Woche', 'Monat', 'Agenda'] as const
const groups = ['Alle', 'Meine Folgen', 'Premieren', 'Beobachtet'] as const
const weekdays = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']
const kinds = { series: 'Serie', movie: 'Film', anime: 'Anime' }
const dayFormat = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })
const monthFormat = new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric' })
const keyOf = (value: Date) => [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-')
const parse = (key: string) => new Date(key + 'T12:00:00')
const offset = (date: Date, count: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + count, 12)
const monday = (date: Date) => offset(date, -((date.getDay() + 6) % 7))
const confirmed = (event: Event) => event.status !== 'Angekündigt'

export function RadarPage({ mobile = false }: { mobile?: boolean }) {
  const tv = useFormFactor() === 'tv' && !mobile
  const { focus, setFocus } = useFocusEngine()
  const profile = getActiveProfileId()
  const root = useRef<HTMLDivElement>(null)
  useAutoScrollRow(root)
  const [view, setView] = useState<(typeof views)[number]>('Monat')
  const [group, setGroup] = useState<(typeof groups)[number]>('Alle')
  const [kind, setKind] = useState('')
  const [available, setAvailable] = useState(false)
  const [filters, setFilters] = useState(false)
  const [inbox, setInbox] = useState(false)
  const today = keyOf(new Date())
  const [day, setDay] = useState(today)
  const [expanded, setExpanded] = useState(false)
  const [detail, setDetail] = useState('')
  const selected = parse(day)
  const first = new Date(selected.getFullYear(), selected.getMonth(), 1, 12)
  const start = view === 'Monat' ? monday(first) : view === 'Woche' ? monday(selected) : selected
  const end = view === 'Monat'
    ? offset(monday(new Date(selected.getFullYear(), selected.getMonth() + 1, 0, 12)), 6)
    : offset(start, 6)
  const queryKey = ['radar', profile, keyOf(start), keyOf(end)]
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiFetch<{ events: Event[]; notices: Event[]; partial: boolean }>('/api/radar', {
      params: { start: keyOf(start), end: keyOf(end) }, signal,
    }),
    staleTime: 120_000,
    refetchInterval: 300_000,
  })
  const client = useQueryClient()
  const mutation = useMutation({
    mutationFn: ({ event, preference }: { event: Event; preference: string | null }) =>
      apiFetch('/api/radar/follow', { method: 'PUT', body: { id: event.id.split(':').slice(0, 2).join(':'), preference } }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['radar', profile] }),
  })
  const events = useMemo(() => (query.data?.events ?? []).filter(event =>
    (!kind || event.kind === kind) && (!available || confirmed(event)) &&
    (group === 'Alle' || (group === 'Premieren' && event.premiere) ||
      (group === 'Meine Folgen' && !!event.url) || (group === 'Beobachtet' && !!event.follow)),
  ), [query.data, kind, available, group])
  const days: string[] = []
  for (let date = start; date <= end; date = offset(date, 1)) days.push(keyOf(date))
  const rows: number[] = []
  let row = -1
  const begin = () => { row = rows.length; rows.push(0) }
  const cell = () => {
    const current = row
    const col = rows[current]++
    return {
      'data-radar-cell': current + ':' + col,
      'data-row': current,
      'data-col': col,
      className: tv && focus.region === 'content' && focus.row === current && focus.col === col ? 'is-foc' : '',
      onMouseEnter: (event: React.MouseEvent) => {
        if (tv) setFocus({ region: 'content', row: current, col }, event)
      },
    }
  }
  useRegisterNav(rows, (r, c) => root.current?.querySelector<HTMLElement>('[data-radar-cell="' + r + ':' + c + '"]')?.click(),
    [view, group, kind, available, filters, day, expanded, detail, inbox, query.data])
  const select = (value: string) => {
    setExpanded(view !== 'Monat' || value !== day || !expanded)
    setDay(value)
    setDetail('')
  }
  const move = (delta: number) => {
    setDay(keyOf(view === 'Monat' ? new Date(selected.getFullYear(), selected.getMonth() + delta, 1, 12) : offset(selected, 7 * delta)))
    setExpanded(false)
    setDetail('')
  }
  function cards(list: Event[]) {
    return list.map(event => {
      begin()
      return <div key={event.id + event.date} className="radar-event">
        <button {...cell()} aria-expanded={detail === event.id} onClick={() => setDetail(detail === event.id ? '' : event.id)}>
          {event.poster && <img src={event.poster} alt="" loading="lazy" />}
          <span><strong>{event.title}</strong><small>{kinds[event.kind]} · {event.label}</small>
            <small className={confirmed(event) ? 'radar-ready' : ''}>{event.message ?? event.status}</small></span>
        </button>
        {!event.catalog && <button {...cell()} aria-pressed={!!event.follow} aria-label={event.follow ? 'Beobachtung beenden' : 'Beobachten'}
          disabled={mutation.isPending} onClick={() => mutation.mutate({ event, preference: event.follow ? null : 'available' })}>
          <Icon name={event.follow ? 'check' : 'bell'} />
        </button>}
        {detail === event.id && <div className="radar-detail">
          {(() => { begin(); return null })()}
          {event.url && <Link {...cell()} to={(mobile ? '/serie?url=' + encodeURIComponent(event.url) : detailPath(event.url))}>Zur Serie</Link>}
          {!event.catalog && ['available', 'dub', 'date'].map((preference, index) => <button key={preference} {...cell()}
            aria-pressed={event.follow === preference} disabled={mutation.isPending}
            onClick={() => mutation.mutate({ event, preference })}>
            {['Verfügbarkeit', 'DE-Ton', 'Terminänderung'][index]}
          </button>)}
        </div>}
      </div>
    })
  }
  function calendar() {
    return Array.from({ length: days.length / 7 }, (_, index) => {
      begin()
      const week = days.slice(index * 7, index * 7 + 7)
      return <div key={week[0]} className="radar-week-block">
        <div className="radar-grid">{week.map((date, index) => {
          const releases = events.filter(event => event.date === date)
          const attrs = cell()
          return <button key={date} {...attrs}
            className={attrs.className + (date === day ? ' radar-selected' : '') + (releases.length ? ' radar-filled' : '')}
            aria-label={dayFormat.format(parse(date)) + ', ' + releases.length + ' Termine'}
            aria-expanded={date === day && expanded} onClick={() => select(date)}>
            <span className={'radar-day' + (date === today ? ' radar-today' : '')}>{weekdays[index]} {parse(date).getDate()}</span>
            {releases.slice(0, 4).map(event => <span className="radar-preview" key={event.id + event.date}>
              {event.poster && <img src={event.poster} alt="" loading="lazy" />}
              <span><strong>{event.title}</strong><small className={confirmed(event) ? 'radar-ready' : ''}>{event.label}</small></span>
            </span>)}
            {releases.length > 4 && <small>+{releases.length - 4} weitere</small>}
          </button>
        })}</div>
        {view === 'Monat' && expanded && week.includes(day) && <div className="radar-day-list">
          <h2>{dayFormat.format(selected)}</h2>{cards(events.filter(event => event.date === day))}
          {!events.some(event => event.date === day) && <p>Keine Termine für diesen Tag.</p>}
        </div>}
      </div>
    })
  }

  return <div className="radar" ref={root}>
    <header>
      <div><p className="radar-brand">REDSTREAM</p><h1>Veröffentlichungsradar</h1></div>
      {(() => { begin(); return null })()}
      <button {...cell()} onClick={() => { setInbox(!inbox); setDetail('') }}>
        {inbox ? 'Kalender' : 'Meldungen'} {!inbox && !!query.data?.notices.length && '· ' + query.data.notices.length}
      </button>
    </header>
    {inbox ? <section><h2>Meldungen im gewählten Zeitraum</h2>
      {cards(query.data?.notices ?? [])}{!query.data?.notices.length && <p>Keine Meldungen.</p>}
    </section> : <>
      {(() => { begin(); return null })()}
      <div className="radar-controls">
        {views.map(option => <button key={option} {...cell()} aria-pressed={view === option}
          onClick={() => { setView(option); setExpanded(false) }}>{option}</button>)}
        <button {...cell()} aria-expanded={filters} onClick={() => setFilters(!filters)}>Filter</button>
      </div>
      {(() => { begin(); return null })()}
      <div className="radar-controls">{groups.map(option => <button key={option} {...cell()}
        aria-pressed={group === option} onClick={() => setGroup(option)}>{option}</button>)}</div>
      {filters && <>
        {(() => { begin(); return null })()}
        <div className="radar-controls">
          {Object.entries({ '': 'Alle Typen', ...kinds }).map(([value, name]) =>
            <button key={value} {...cell()} aria-pressed={kind === value} onClick={() => setKind(value)}>{name}</button>)}
          <button {...cell()} aria-pressed={available} onClick={() => setAvailable(!available)}>Nur verfügbar</button>
        </div>
      </>}
      {(() => { begin(); return null })()}
      <div className="radar-period">
        <h2>{monthFormat.format(selected)}</h2>
        <button {...cell()} onClick={() => select(today)}>Heute</button>
        <button {...cell()} aria-label="Zurückblättern" onClick={() => move(-1)}><Icon name="chevL" /></button>
        <button {...cell()} aria-label="Weiterblättern" onClick={() => move(1)}><Icon name="chevR" /></button>
      </div>
      {query.isPending && <p role="status">Kalender wird geladen …</p>}
      {query.isError && <p role="alert">Kalender konnte nicht geladen werden.</p>}
      {query.data?.partial && <p role="status">Einige Kalenderdaten fehlen vorübergehend.</p>}
      {view !== 'Agenda' && calendar()}
      {view === 'Woche' && <section><h2>{dayFormat.format(selected)}</h2>{cards(events.filter(event => event.date === day))}
        {query.isSuccess && !events.some(event => event.date === day) && <p>Keine Termine für diesen Tag.</p>}</section>}
      {view === 'Agenda' && <section>{days.map(date => {
        const releases = events.filter(event => event.date === date)
        return releases.length > 0 && <div key={date}><h2>{dayFormat.format(parse(date))}</h2>{cards(releases)}</div>
      })}{query.isSuccess && !events.length && <p>Keine Termine in diesen sieben Tagen.</p>}</section>}
    </>}
    {mutation.isError && <p role="alert">Beobachtung konnte nicht gespeichert werden.</p>}
    <footer>Neue Folgen aus „Meine Liste“ · Termindaten und Cover von TMDB</footer>
  </div>
}
