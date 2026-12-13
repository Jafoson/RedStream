// Direct streaming — src/aniworld/web/live_stream.py. Plays an episode that
// isn't downloaded straight from the hoster, relayed through the backend
// (the hosters need Referer/Origin headers a browser can't send).
//
// Resolving runs as a background job on the server: some sites (S.to from
// the server's datacenter IP) only show the player after a verification in a
// real browser that the viewer has to complete. While that is waiting, the
// job reports `captcha: true` and <CaptchaOverlay> (mounted once at the app
// root) shows the server browser's screen and forwards the viewer's clicks.
import { ApiError, apiFetch } from './client'
import { hideCaptcha, showCaptcha } from './captchaStore'

export type LiveKind = 'hls' | 'file'

export interface LiveStream {
  url: string
  kind: LiveKind
  provider: string
}

interface LiveJob {
  status: 'resolving' | 'done' | 'failed' | 'cancelled'
  captcha: boolean
  url?: string
  kind?: LiveKind
  provider?: string
  error?: string
}

const POLL_MS = 1000

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(new DOMException('Aborted', 'AbortError'))
      },
      { once: true },
    )
  })
}

export function cancelLiveJob(jobId: number): Promise<void> {
  return apiFetch<void>(`/api/live/jobs/${jobId}`, { method: 'DELETE' }).catch(() => undefined)
}

export async function resolveLiveStream(
  input: { episodeUrl: string; language?: string; provider?: string },
  opts: { signal?: AbortSignal } = {},
): Promise<LiveStream> {
  const { job } = await apiFetch<{ job: number }>('/api/live/resolve', {
    method: 'POST',
    body: { episode_url: input.episodeUrl, language: input.language, provider: input.provider, async: true },
    signal: opts.signal,
  })
  try {
    for (;;) {
      await sleep(POLL_MS, opts.signal)
      const state = await apiFetch<LiveJob>(`/api/live/jobs/${job}`, { signal: opts.signal })
      if (state.status === 'resolving') {
        if (state.captcha) showCaptcha(job)
        else hideCaptcha(job)
        continue
      }
      hideCaptcha(job)
      if (state.status === 'done' && state.url && state.kind) {
        return { url: state.url, kind: state.kind, provider: state.provider ?? '' }
      }
      throw new ApiError(state.error || 'Direct streaming unavailable', 502)
    }
  } catch (err) {
    hideCaptcha(job)
    if (opts.signal?.aborted) void cancelLiveJob(job)
    throw err
  }
}

// Per-browser preference (Settings → Wiedergabe); on unless switched off.
const DIRECT_STREAM_KEY = 'rstv_direct_stream'

export function isDirectStreamEnabled(): boolean {
  try {
    return localStorage.getItem(DIRECT_STREAM_KEY) !== '0'
  } catch {
    return true
  }
}

export function setDirectStreamEnabled(on: boolean): void {
  try {
    localStorage.setItem(DIRECT_STREAM_KEY, on ? '1' : '0')
  } catch {
    // private mode etc. — the default (on) applies
  }
}
