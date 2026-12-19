import { useQueries } from "@tanstack/react-query"
import { useMemo } from "react"
import { rank, sources, type SearchResult, type SearchSite } from "./catalog"
export type { SearchResult, SearchSite } from "./catalog"
import { apiFetch } from './client'

export function search(keyword: string, site: SearchSite): Promise<SearchResult[]> {
  return apiFetch<{ results: SearchResult[] }>('/api/search', {
    method: 'POST',
    body: { keyword, site },
    skipProfile: true,
  }).then((r) => r.results)
}

export function useCatalogSearch(query: string) {
  const sites = Object.keys(sources) as SearchSite[]
  const results = useQueries({
    queries: sites.map(site => ({
      queryKey: ['catalog-search', site, query],
      queryFn: () => search(query, site),
      enabled: !!query,
      staleTime: 60_000,
      retry: 1,
    })),
  })
  const [anime, series, movies] = results.map(r => r.data)
  const items = useMemo(() => rank([...(anime ?? []), ...(series ?? []), ...(movies ?? [])], query),
    [anime, series, movies, query])
  return {
    items,
    isFetching: results.some(r => r.isFetching),
    isError: results.every(r => r.isError),
    missing: sites.filter((_, i) => results[i].isError).map(site => sources[site]),
    retry: () => results.filter(r => r.isError).forEach(r => void r.refetch()),
  }
}
