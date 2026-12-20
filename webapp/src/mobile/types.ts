/** One episode to play — on the phone or on a TV (same shape as the native apps' PlayItem). */
export interface PlayItem {
  episodeUrl: string
  seriesTitle: string
  seriesUrl: string
  season: number
  episodeNumber: number
  episodeTitle?: string
  absoluteEpisodeNumber?: number | null
  language?: string
  provider?: string
  /** Set when the episode is on the server's disk (plays from there). */
  startAt?: number
  folder?: string | null
}

export interface CastScreenState {
  status?: 'idle' | 'loading' | 'playing' | 'paused' | 'buffering'
  episode_url?: string
  series_url?: string
  episode_title?: string
  language?: string
  series_title?: string
  season?: number
  episode_number?: number
  position?: number
  duration?: number
}

export interface CastScreen {
  id: string
  name: string
  /** 'chromecast': a Cast device the server plays on (web/chromecast.py). */
  kind?: 'browser' | 'chromecast'
  model?: string | null
  profile_id: number | null
  profile_name: string | null
  online: boolean
  state: CastScreenState
}
