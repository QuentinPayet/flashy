import type { ZhCharInfo } from './ai'
import type { Card, SavedStory } from './db'
import { defKey } from './text'

const HAN_CHAR_RE = /\p{Script=Han}/u
const CACHE_KEY = 'flashy:zh-chars-v1'
const MAX_CACHE_ENTRIES = 1500

let memCache: Map<string, ZhCharInfo> | null = null

function ensureCache(): Map<string, ZhCharInfo> {
  if (memCache) return memCache
  const map = new Map<string, ZhCharInfo>()
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CACHE_KEY) : null
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, ZhCharInfo>
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (v && typeof v.char === 'string' && typeof v.meaning === 'string') {
            map.set(k, v)
          }
        }
      }
    }
  } catch {
    /* ignore corrupt or unavailable storage */
  }
  memCache = map
  return map
}

/** Extract unique Han characters from a Chinese word in order of appearance. */
export function extractHanChars(word: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const ch of Array.from(word)) {
    if (!HAN_CHAR_RE.test(ch) || seen.has(ch)) continue
    seen.add(ch)
    out.push(ch)
  }
  return out
}

/** Breakdowns explained in another language are kept apart; English ones keep
 *  the bare character as their key, as they always have. */
function cacheKey(ch: string, native?: string): string {
  return !native || native === 'English' ? ch : `${native}:${ch}`
}

export function getCachedZhChar(ch: string, native?: string): ZhCharInfo | undefined {
  return ensureCache().get(cacheKey(ch, native))
}

export function saveCachedZhChars(entries: Map<string, ZhCharInfo>, native?: string): void {
  if (entries.size === 0) return
  const cache = ensureCache()
  for (const [k, v] of entries) cache.set(cacheKey(k, native), v)
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(cache)))
    }
  } catch {
    /* ignore storage quota / private mode */
  }
}

export function clearZhCharCache(): void {
  memCache = null
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(CACHE_KEY)
  } catch {
    /* ignore */
  }
}

export interface RelatedCharWord {
  word: string
  meaning: string
  roman?: string
  status: 'known' | 'inStudy' | 'new'
}

/** Offline scan of the user's deck cards and current story glossary for other
 *  words containing `ch`, prioritizing active-study and known vocabulary. */
export function findRelatedWords(
  ch: string,
  excludeKey: string,
  cards: Card[],
  glossary: SavedStory['glossary'],
  limit = 8,
): RelatedCharWord[] {
  if (!ch) return []
  const byKey = new Map<string, RelatedCharWord>()

  for (const c of cards) {
    if (c.ignored) continue
    const k = defKey(c.word)
    if (!k || k === excludeKey || k === ch || !c.word.includes(ch)) continue
    byKey.set(k, {
      word: c.word,
      meaning: c.meaning,
      roman: c.roman,
      status: c.known ? 'known' : 'inStudy',
    })
  }

  for (const g of glossary) {
    const k = defKey(g.word)
    if (!k || k === excludeKey || k === ch || !g.word.includes(ch) || byKey.has(k)) continue
    byKey.set(k, {
      word: g.word,
      meaning: g.meaning,
      roman: g.roman,
      status: 'new',
    })
  }

  const order = { inStudy: 0, known: 1, new: 2 } as const
  return [...byKey.values()]
    .sort((a, b) => order[a.status] - order[b.status] || a.word.length - b.word.length)
    .slice(0, limit)
}
