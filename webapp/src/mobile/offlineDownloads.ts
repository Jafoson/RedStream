import { authHeaders, getActiveProfileId } from '../api/client'
import { enqueueDownload, findQueueItemByEpisode, getQueue } from '../api/queue'
import { getEpisodes, getPreferredLanguage, getProviders, getSeasons } from '../api/series'
import { getStreamUrl } from '../api/stream'
import { epCode, sortLanguages } from './format'
import type { PlayItem } from './types'

const cacheName = 'redstream-offline-media-v1'

export type DownloadProgress =
  | { phase: 'checking' | 'queued' | 'packaging' | 'saving' }
  | { phase: 'server'; percent?: number }
  | { phase: 'transfer'; received: number; total: number }

export async function savedEpisodes(profile = getActiveProfileId()): Promise<Set<string>> {
  if (profile == null || !('caches' in window)) return new Set()
  const prefix = '/offline-media/' + profile + '/'
  const cache = await caches.open(cacheName)
  const paths = (await cache.keys()).map(request => new URL(request.url).pathname)
  return new Set(paths.filter(path => path.startsWith(prefix) && path.endsWith('.mp4'))
    .map(path => decodeURIComponent(path.slice(prefix.length, -4))))
}

export function registerOfflineWorker() {
  if (!('serviceWorker' in navigator) || !('caches' in window)) {
    return Promise.reject(new Error('Offline-Downloads sind in diesem Browser nicht verfügbar.'))
  }
  return navigator.serviceWorker.register('/offline-sw.js')
}

async function prepare(item: PlayItem, signal: AbortSignal, onProgress: (progress: DownloadProgress) => void) {
  async function findFolder() {
    const season = (await getSeasons(item.seriesUrl)).find(value => value.season_number === item.season)
    if (!season) return null
    const episode = (await getEpisodes(season.url)).find(value => value.url === item.episodeUrl)
    return episode?.downloaded ? episode.folder : null
  }

  let folder = item.folder || await findFolder()
  signal.throwIfAborted()
  if (!folder) {
    let queueId = await findQueueItemByEpisode(item.episodeUrl)
    signal.throwIfAborted()
    if (queueId == null) {
      const providers = await getProviders(item.episodeUrl)
      const preferred = item.language ?? await getPreferredLanguage(item.seriesUrl).catch(() => undefined)
      const language = preferred && providers[preferred]?.length ? preferred : sortLanguages(Object.keys(providers))[0]
      const provider = language && providers[language]?.[0]
      if (!provider) throw new Error('Für diese Folge ist keine Quelle verfügbar.')
      signal.throwIfAborted()
      const result = await enqueueDownload({
        title: item.seriesTitle, series_url: item.seriesUrl, episodes: [item.episodeUrl],
        language, provider,
      })
      queueId = result.queue_id
    }

    const deadline = Date.now() + 20 * 60_000
    while (Date.now() < deadline) {
      signal.throwIfAborted()
      const entry = (await getQueue()).items.find(value => value.id === queueId)
      if (!entry || entry.status === 'completed') {
        folder = await findFolder()
        if (!folder) throw new Error('Die vorbereitete Folge wurde auf dem Server nicht gefunden.')
        break
      }
      if (entry.status === 'cancelled' || entry.status === 'failed') {
        throw new Error('Der Server konnte die Folge nicht herunterladen.')
      }
      onProgress(entry.status === 'queued' ? { phase: 'queued' } : { phase: 'server', percent: entry.progress })
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
    if (!folder) throw new Error('Die Server-Vorbereitung dauert noch an. Versuche es später erneut.')
  }
  signal.throwIfAborted()
  return getStreamUrl({ folder, season: item.season, episode: item.episodeNumber })
}

export async function downloadEpisode(
  item: PlayItem,
  signal: AbortSignal,
  onProgress: (progress: DownloadProgress) => void,
) {
  const profile = getActiveProfileId()
  if (profile == null) throw new Error('Wähle zuerst ein Profil aus.')
  await registerOfflineWorker()
  const cache = await caches.open(cacheName)
  const target = new URL(
    '/offline-media/' + profile + '/' + encodeURIComponent(item.episodeUrl) + '.mp4',
    window.location.origin,
  ).href
  if (await cache.match(target)) return
  // Best effort. Safari can decline persistent storage.
  void navigator.storage?.persist?.().catch(() => {})
  onProgress({ phase: 'checking' })
  const path = await prepare(item, signal, onProgress)
  onProgress({ phase: 'packaging' })
  const response = await fetch('/api/offline/file', {
    method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ path }), signal,
  })
  if (!response.ok) {
    const error = await response.json().catch(() => null)
    throw new Error(error?.error ?? 'Die Folge konnte nicht übertragen werden.')
  }
  if (!response.body || !response.headers.get('Content-Type')?.startsWith('video/mp4')) {
    throw new Error('Der Server hat keine Videodatei geliefert.')
  }
  const total = Number(response.headers.get('Content-Length'))
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined)
  if (total && estimate?.quota && estimate.usage != null && total > estimate.quota - estimate.usage) {
    await response.body.cancel()
    throw new Error('Auf diesem Gerät ist nicht genug Speicher frei.')
  }
  const reader = response.body.getReader()
  let received = 0
  let lastUpdate = 0
  onProgress({ phase: 'transfer', received, total })
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) {
        onProgress({ phase: 'saving' })
        controller.close()
        return
      }
      received += value.byteLength
      if (Date.now() - lastUpdate >= 250) {
        lastUpdate = Date.now()
        onProgress({ phase: 'transfer', received, total })
      }
      controller.enqueue(value)
    },
    cancel: () => reader.cancel(),
  })
  try {
    await cache.put(target, new Response(stream, {
      headers: {
        'Content-Type': 'video/mp4',
        'Accept-Ranges': 'bytes',
        'X-Title': encodeURIComponent(item.seriesTitle),
        'X-Episode': encodeURIComponent(epCode(item.season, item.episodeNumber) +
          (item.episodeTitle ? ' · ' + item.episodeTitle : '')),
      },
    }))
  } catch (error) {
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      throw new Error('Auf diesem Gerät ist nicht genug Speicher frei.')
    }
    throw error
  }
}
