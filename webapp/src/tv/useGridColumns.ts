import { useEffect, useState } from 'react'
import { MOBILE_S_MAX, MOBILE_L_MAX, TABLET_MAX } from '../styles/breakpoints'
import { useFormFactor, type FormFactor } from '../styles/useFormFactor'

// Width boundaries of the denser desktop/TV tiers (the sub-1024px tiers come
// from styles/breakpoints.ts). Each one is a matchMedia listener below, so the
// hook only re-renders when a tier is actually crossed.
const PC_5_MAX = 1179
const PC_6_MAX = 1359
const TV_4_MAX = 1099
const TV_5_MAX = 1599

function computeColumns(form: FormFactor): number {
  const w = window.innerWidth
  if (w <= MOBILE_S_MAX) return 2
  if (w <= MOBILE_L_MAX) return 3
  if (w <= TABLET_MAX) return 4
  if (form === 'tv') {
    // 10-foot: fewer, larger tiles — 6 × ~248px at 1920 (mockup), never
    // squeezed below 4 on a 720p stage.
    if (w <= TV_4_MAX) return 4
    if (w <= TV_5_MAX) return 5
    return 6
  }
  // PC: dense — 7 posters per row at 1440 (mockup), 5 at the narrow end.
  if (w <= PC_5_MAX) return 5
  if (w <= PC_6_MAX) return 6
  return 7
}

const BOUNDS = [MOBILE_S_MAX, MOBILE_L_MAX, TABLET_MAX, TV_4_MAX, PC_5_MAX, PC_6_MAX, TV_5_MAX]

// Single source of truth for "how many columns is the poster grid showing
// right now" — used identically by JS row-chunking (for the D-pad
// focus-engine's row/col shape, via tv/gridColumns.ts's chunk()) and by CSS
// (via a `--grid-cols` custom property set on the grid container). Because
// both consumers read the exact same number from here, there's no second
// value to keep in sync by convention — the JS/CSS desync failure mode this
// exists to prevent can't happen by construction.
export function useGridColumns(): number {
  const form = useFormFactor()
  const [cols, setCols] = useState(() => computeColumns(form))

  useEffect(() => {
    const update = () => setCols(computeColumns(form))
    const queries = BOUNDS.map((b) => window.matchMedia(`(max-width: ${b}px)`))
    queries.forEach((q) => q.addEventListener('change', update))
    update()
    return () => queries.forEach((q) => q.removeEventListener('change', update))
  }, [form])

  return cols
}
