export const sources = { aniworld: 'AniWorld', sto: 'SerienStream', megakino: 'MegaKino' }
export type SearchSite = keyof typeof sources
export const categories = [
  { id: 'all', label: 'Alle' },
  { id: 'series', label: 'Serien' },
  { id: 'anime', label: 'Anime' },
  { id: 'movie', label: 'Filme' },
] as const
export type Category = typeof categories[number]['id']
export interface SearchResult {
  title: string
  url: string
  poster_url?: string
  kind?: Exclude<Category, 'all'>
  source?: SearchSite
  year?: string
}

export function description(item: SearchResult) {
  const label = item.kind && { anime: 'Anime', series: 'Serie', movie: 'Film' }[item.kind]
  return [label, item.year, item.source && sources[item.source]].filter(Boolean).join(' · ')
}

function normalize(text: string) {
  return text.toLowerCase().replace(/[-:.,!_\s]+/g, ' ').trim()
}

export function rank(items: SearchResult[], query: string) {
  const term = normalize(query)
  const seen = new Set<string>()
  return items.filter(item => {
    // A title (even with a year) is not a unique identifier across catalogs.
    const key = item.url.replace(/\/$/, '')
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  }).map(item => {
    const title = normalize(item.title)
    const score = title === term ? 0 : title.startsWith(term + ' ') ? 1 : title.includes(term) ? 2 : 3
    return { item, score }
  }).sort((a, b) => a.score - b.score).map(entry => entry.item)
}
