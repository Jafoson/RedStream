// Reads the `html[data-form]` attribute main.tsx keeps in sync (tv | pc |
// phone) as a React value, for the few places that need to branch in JS
// rather than in form-scoped CSS (Sidebar expansion, grid column caps).
import { useSyncExternalStore } from 'react'

export type FormFactor = 'tv' | 'pc' | 'phone'

function read(): FormFactor {
  const v = document.documentElement.getAttribute('data-form')
  return v === 'tv' || v === 'phone' ? v : 'pc'
}

const listeners = new Set<() => void>()
let observer: MutationObserver | null = null

function emit() {
  for (const l of listeners) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!observer) {
    observer = new MutationObserver(emit)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-form'],
    })
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size && observer) {
      observer.disconnect()
      observer = null
    }
  }
}

export function useFormFactor(): FormFactor {
  return useSyncExternalStore(subscribe, read)
}
