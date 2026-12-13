// Shows the server's verification browser while a direct-stream resolve waits
// for the viewer (api/live.ts → captchaStore): a live screenshot from
// /api/captcha/<job>/screenshot, and every click/tap on it is forwarded to
// /api/captcha/<job>/click in the screenshot's own pixel coordinates.
import { useEffect, useRef, useState } from 'react'
import { apiFetch, authHeaders, apiUrl } from '../../api/client'
import { useCaptchaJob } from '../../api/captchaStore'
import { cancelLiveJob } from '../../api/live'
import './CaptchaOverlay.css'

const REFRESH_MS = 700

export function CaptchaOverlay() {
  const jobId = useCaptchaJob()
  const [src, setSrc] = useState<string | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)

  useEffect(() => {
    if (jobId === null) {
      setSrc(null)
      return
    }
    let stopped = false
    let lastUrl: string | null = null
    const tick = async () => {
      while (!stopped) {
        try {
          const res = await fetch(apiUrl(`/api/captcha/${jobId}/screenshot`, { t: Date.now() }), {
            headers: authHeaders(),
          })
          if (res.ok && res.headers.get('content-type')?.startsWith('image/')) {
            const url = URL.createObjectURL(await res.blob())
            if (stopped) {
              URL.revokeObjectURL(url)
              break
            }
            setSrc(url)
            if (lastUrl) URL.revokeObjectURL(lastUrl)
            lastUrl = url
          }
        } catch {
          // next tick
        }
        await new Promise((r) => setTimeout(r, REFRESH_MS))
      }
    }
    void tick()
    return () => {
      stopped = true
      if (lastUrl) URL.revokeObjectURL(lastUrl)
    }
  }, [jobId])

  if (jobId === null) return null

  function handleClick(e: React.MouseEvent<HTMLImageElement>) {
    const img = imgRef.current
    if (!img || !img.naturalWidth) return
    const rect = img.getBoundingClientRect()
    const x = Math.round(((e.clientX - rect.left) / rect.width) * img.naturalWidth)
    const y = Math.round(((e.clientY - rect.top) / rect.height) * img.naturalHeight)
    void apiFetch(`/api/captcha/${jobId}/click`, { method: 'POST', body: { x, y } }).catch(() => undefined)
  }

  return (
    <div className="captcha-overlay" role="dialog" aria-modal="true" aria-label="Bestätigung erforderlich">
      <div className="captcha-overlay__panel">
        <h2 className="captcha-overlay__title">Kurz bestätigen</h2>
        <p className="captcha-overlay__hint">
          Die Seite möchte vor dem Abspielen eine Bestätigung. Klicke oder tippe im Bild unten, wie du es auf der
          Seite selbst tun würdest – danach startet der Stream automatisch.
        </p>
        <div className="captcha-overlay__frame">
          {src ? (
            <img ref={imgRef} src={src} alt="Bestätigungsseite" className="captcha-overlay__img" onClick={handleClick} />
          ) : (
            <div className="spinner" />
          )}
        </div>
        <button type="button" className="btn btn-ghost captcha-overlay__cancel" onClick={() => void cancelLiveJob(jobId)}>
          Abbrechen
        </button>
      </div>
    </div>
  )
}
