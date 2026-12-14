let cached: Set<string> | null = null
let loading: Promise<Set<string>> | null = null

/** Synchronously return the Chinese multi-character lexicon once loaded, or null before it arrives. */
export function getZhBaseWords(): Set<string> | null {
  return cached
}

/** Lazy-load the Chinese multi-character lexicon (only fetched on Chinese decks). */
export function loadZhBaseWords(): Promise<Set<string>> {
  if (cached) return Promise.resolve(cached)
  if (!loading) {
    loading = import('./data/zh-words.json')
      .then((m) => {
        const raw = typeof m.default === 'string' ? m.default : ''
        cached = new Set(raw ? raw.split(' ') : [])
        return cached
      })
      .catch(() => new Set<string>())
  }
  return loading
}
