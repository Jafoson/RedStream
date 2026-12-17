import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import App from './App.tsx'
import { AuthProvider } from './context/AuthContext.tsx'
import { applyTvAttribute } from './tv/detectTv.ts'
import { applyMobileAttribute } from './mobile/view.ts'
import { captureInstallPrompt } from './mobile/install.ts'
import './styles/theme.css'
import './styles/global.css'

// Set before the first paint (not from a useEffect, which would run after
// React's initial commit) so a real TV browser never flashes non-TV sizing
// for a frame before GridPage's [data-tv]-scoped CSS takes effect.
applyTvAttribute()
applyMobileAttribute()

// `html[data-form]` = tv | pc | phone — one switch the form-scoped CSS and
// components hang off, derived from the two detectors above (phone wins over
// tv, and neither set means PC). Kept in sync with a MutationObserver because
// Settings can flip the TV/mobile overrides at runtime.
function syncFormAttribute(): void {
  const el = document.documentElement
  const form =
    el.getAttribute('data-mobile') === 'true'
      ? 'phone'
      : el.getAttribute('data-tv') === 'true'
        ? 'tv'
        : 'pc'
  el.setAttribute('data-form', form)
}
syncFormAttribute()
new MutationObserver(syncFormAttribute).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['data-tv', 'data-mobile'],
})
captureInstallPrompt()

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <App />
        </AuthProvider>
      </QueryClientProvider>
    </BrowserRouter>
  </StrictMode>,
)
