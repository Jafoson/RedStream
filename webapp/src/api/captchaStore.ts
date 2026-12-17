// Whether a direct-stream resolve is currently waiting on the server's browser
// verification (see api/live.ts). The backend solves ALTCHA/Turnstile itself,
// so this only drives a small "wird geprüft…" hint — there is no viewer
// overlay the viewer has to complete by hand.
import { useSyncExternalStore } from 'react'

let verifying = false
const listeners = new Set<() => void>()

function emit() {
  for (const l of listeners) l()
}

export function setVerifying(active: boolean): void {
  if (verifying === active) return
  verifying = active
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useVerifying(): boolean {
  return useSyncExternalStore(subscribe, () => verifying)
}
