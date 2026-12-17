// Port of app/lib/screens/web_access_screen.dart. Shown only on this web
// build — there is no username/password form here. A browser without a
// valid token asks the backend for access, and an admin has to approve it
// from the server terminal (`aniworld --web-requests` / `--web-approve
// <id>`). This screen just polls until that happens.
import { useCallback, useEffect, useRef, useState } from 'react'
import { pollAccess, requestAccess } from '../api/webappAuth'
import { setToken } from '../api/client'
import { useAuth } from '../context/AuthContext'
import { Icon } from '../components/layout/icons'
import './WebAccessPage.css'

const DEVICE_ID_KEY = 'rstv_device_id'
const POLL_INTERVAL_MS = 3000
// Connection error: retry on its own after this many seconds (mockup
// "Zugriff – verweigert / Fehler"), the button retries immediately.
const RETRY_SECONDS = 8

type State = 'requesting' | 'pending' | 'denied' | 'error'

export function WebAccessPage() {
  const { refresh } = useAuth()
  const [state, setState] = useState<State>('requesting')
  const [code, setCode] = useState<string | null>(null)
  // True while polls fail (server unreachable) — the page keeps trying and
  // says so instead of looking frozen.
  const [offline, setOffline] = useState(false)
  const [retryIn, setRetryIn] = useState(RETRY_SECONDS)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const deviceIdRef = useRef<string | null>(null)
  // Guards against React StrictMode's dev-only double-invoke of this effect,
  // which would otherwise fire two concurrent request-access POSTs (a real
  // server-side side effect, not idempotent) before either resolves. Retry
  // clicks bypass this guard intentionally — it only protects the initial
  // automatic mount.
  const startedRef = useRef(false)

  const stopPolling = useCallback(() => {
    if (pollRef.current !== null) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
  }, [])

  const checkStatus = useCallback(async () => {
    const deviceId = deviceIdRef.current
    if (!deviceId) return
    try {
      const result = await pollAccess(deviceId)
      setOffline(false)
      if (result.code) setCode(result.code)
      if (result.status === 'approved' && result.token) {
        stopPolling()
        localStorage.removeItem(DEVICE_ID_KEY)
        setToken(result.token)
        await refresh()
      } else if (result.status === 'denied' || result.status === 'revoked') {
        stopPolling()
        localStorage.removeItem(DEVICE_ID_KEY)
        setState('denied')
      }
      // 'pending' — keep polling.
    } catch {
      // Transient network error while polling — keep trying, matching the
      // Flutter screen's behavior exactly (but tell the user).
      setOffline(true)
    }
  }, [refresh, stopPolling])

  const start = useCallback(async () => {
    setState('requesting')
    setCode(null)
    setOffline(false)
    setRetryIn(RETRY_SECONDS)
    stopPolling()
    let deviceId = localStorage.getItem(DEVICE_ID_KEY)
    if (!deviceId) {
      try {
        const result = await requestAccess()
        deviceId = result.device_id
        setCode(result.code)
        localStorage.setItem(DEVICE_ID_KEY, deviceId)
      } catch {
        setState('error')
        return
      }
    }
    deviceIdRef.current = deviceId
    setState('pending')
    pollRef.current = setInterval(checkStatus, POLL_INTERVAL_MS)
    checkStatus()
  }, [checkStatus, stopPolling])

  // Auto-retry countdown on a connection error: tick once a second, retry at 0.
  useEffect(() => {
    if (state !== 'error') return
    if (retryIn <= 0) {
      start()
      return
    }
    const t = setTimeout(() => setRetryIn((n) => n - 1), 1000)
    return () => clearTimeout(t)
  }, [state, retryIn, start])

  useEffect(() => {
    if (!startedRef.current) {
      startedRef.current = true
      start()
    }
    return stopPolling
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="web-access">
      <div className="web-access__card" role="status" aria-live="polite">
        <div className="web-access__brand">
          <div className="brand-mark">
            <Icon name="play" w={22} />
          </div>
          <div className="brand-name">
            Red<b>Stream</b>
          </div>
        </div>
        {state === 'requesting' && (
          <>
            <div className="spinner" />
            <p className="web-access__sub">Zugriff wird angefragt …</p>
          </>
        )}
        {state === 'pending' && (
          <>
            <h1 className="web-access__title">Zugriff angefragt</h1>
            <p className="web-access__sub">
              Gib diesen Browser auf dem Server frei. Diese Seite wechselt automatisch weiter.
            </p>
            {code && (
              <>
                <p className="web-access__label">Bestätigungscode</p>
                <div className="web-access__pin" aria-label={`Bestätigungscode ${code}`}>
                  {code}
                </div>
              </>
            )}
            <p className="web-access__label">Im Server-Terminal:</p>
            <pre className="web-access__code">
              <b>$</b> aniworld --web-requests{'\n'}
              <b>$</b> aniworld --web-approve &lt;ID&gt;
            </pre>
            <div className="web-access__wait">
              <div className="spinner" />
              <span>{offline ? 'Server nicht erreichbar – ich versuche es weiter …' : 'Warte auf Freigabe …'}</span>
            </div>
          </>
        )}
        {state === 'denied' && (
          <>
            <div className="web-access__icon web-access__icon--error">✕</div>
            <h1 className="web-access__title">Zugriff verweigert</h1>
            <p className="web-access__sub">
              Die Anfrage wurde abgelehnt, ist abgelaufen oder wurde widerrufen. Frage eine neue Freigabe an.
            </p>
            <button type="button" className="btn btn-primary is-foc" onClick={start} autoFocus>
              Neu anfragen
            </button>
          </>
        )}
        {state === 'error' && (
          <>
            <div className="web-access__icon web-access__icon--error">!</div>
            <h1 className="web-access__title">Verbindungsfehler</h1>
            <p className="web-access__sub">
              Der Server konnte nicht erreicht werden. Neuer Versuch in {retryIn} s.
            </p>
            <button type="button" className="btn btn-primary is-foc" onClick={start} autoFocus>
              Jetzt erneut versuchen
            </button>
          </>
        )}
      </div>
    </div>
  )
}
