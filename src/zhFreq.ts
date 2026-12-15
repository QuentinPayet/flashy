import { ordinal } from './commonWords'
import { defKey } from './text'

export interface ZhRankInfo {
  rank: number | null
  size: number
  band: number
  label: string
  hint: string
}

const HAS_HAN = /\p{Script=Han}/u

let cached: Map<string, number> | null = null
let loading: Promise<Map<string, number>> | null = null

/** Synchronously return the Chinese frequency ranking map once loaded, or null before it arrives. */
export function getZhFreq(): Map<string, number> | null {
  return cached
}

/** Lazy-load the top 50,000 Chinese words frequency ranking (only fetched on Chinese decks). */
export function loadZhFreq(): Promise<Map<string, number>> {
  if (cached) return Promise.resolve(cached)
  if (!loading) {
    loading = import('./data/zh-freq.json')
      .then((m) => {
        const raw = typeof m.default?.words === 'string' ? m.default.words : ''
        const map = new Map<string, number>()
        if (raw) {
          const words = raw.split(' ')
          for (let i = 0; i < words.length; i++) {
            const w = words[i]
            if (w && !map.has(w)) map.set(w, i + 1)
          }
        }
        cached = map
        return map
      })
      .catch(() => new Map<string, number>())
  }
  return loading
}

/** Look up the exact rank and commonality tier for a Chinese word. */
export function zhRankInfo(freqMap: Map<string, number>, word: string): ZhRankInfo | null {
  if (freqMap.size === 0) return null
  const clean = defKey(word)
  if (!clean || !HAS_HAN.test(clean)) return null

  const size = freqMap.size
  const rank = freqMap.get(clean) ?? null
  if (rank === null) {
    const sizeText = size.toLocaleString('en-US')
    return {
      rank: null,
      size,
      band: 5,
      label: `${sizeText}+ · rare`,
      hint: `Outside the ${sizeText} most common Chinese words`,
    }
  }

  const num = rank.toLocaleString('en-US')
  let band: number
  let tier: string
  if (rank <= 500) {
    band = 1
    tier = 'top 500'
  } else if (rank <= 1000) {
    band = 1
    tier = 'top 1k'
  } else if (rank <= 3000) {
    band = 2
    tier = 'top 3k'
  } else if (rank <= 8000) {
    band = 3
    tier = 'common'
  } else if (rank <= 20000) {
    band = 4
    tier = 'top 20k'
  } else {
    band = 5
    tier = 'uncommon'
  }

  return {
    rank,
    size,
    band,
    label: `#${num} · ${tier}`,
    hint: `${ordinal(rank)} most common Chinese word`,
  }
}
