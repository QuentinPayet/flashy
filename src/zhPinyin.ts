export type ZhPinyinFn = (word: string) => string | undefined

let cached: ZhPinyinFn | null = null
let loading: Promise<ZhPinyinFn> | null = null

const HAS_HAN = /\p{Script=Han}/u

/** Synchronously return the Chinese pinyin converter once loaded, or null before it arrives. */
export function getZhPinyin(): ZhPinyinFn | null {
  return cached
}

/** Lazy-load pinyin-pro (only fetched on Chinese decks) and cache a word → tone-marked pinyin helper. */
export function loadZhPinyin(): Promise<ZhPinyinFn> {
  if (cached) return Promise.resolve(cached)
  if (!loading) {
    loading = import('pinyin-pro')
      .then(({ pinyin }) => {
        const fn: ZhPinyinFn = (word: string) => {
          if (!HAS_HAN.test(word)) return undefined
          const out = pinyin(word, { toneType: 'symbol', nonZh: 'consecutive' }).trim()
          return out || undefined
        }
        cached = fn
        return fn
      })
      .catch(() => () => undefined)
  }
  return loading
}
