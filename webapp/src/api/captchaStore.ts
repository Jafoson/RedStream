// Which direct-stream resolve job is waiting for the viewer to complete a
// browser verification on the server (see api/live.ts). One at a time — the
// server runs a single verification browser anyway.
import { useSyncExternalStore } from 'react'

let current: number | null = null
const listeners = new Set<() => void>()

function emit() {
  for (const l of listeners) l()
}

export function showCaptcha(jobId: number): void {
  if (current === jobId) return
  current = jobId
  emit()
}

export function hideCaptcha(jobId: number): void {
  if (current !== jobId) return
  current = null
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useCaptchaJob(): number | null {
  return useSyncExternalStore(subscribe, () => current)
}
