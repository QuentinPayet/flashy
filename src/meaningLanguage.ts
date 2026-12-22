/** The language a deck explains things IN: the meanings, translations,
 *  summaries and notes. English unless the deck says otherwise, which is what
 *  every deck made before this existed was written with. A deck for learning
 *  English needs it set — a meaning written in English is no help there. */

import type { Deck } from './db'
import { langCodeFor } from './speech'

export const DEFAULT_MEANING_LANGUAGE = 'English'

/** Offered for an English deck when the phone's language doesn't settle it. */
const ENGLISH_DECK_FALLBACK = 'French'

export function meaningLanguageOf(deck: Pick<Deck, 'meaningLanguage'> | null | undefined): string {
  return deck?.meaningLanguage?.trim() || DEFAULT_MEANING_LANGUAGE
}

export function isEnglish(language: string): boolean {
  return langCodeFor(language) === 'en'
}

/** "an English", "a French" — for prompts that need the article. */
export function withArticle(language: string): string {
  return `${/^[aeiou]/i.test(language) ? 'an' : 'a'} ${language}`
}

/** The device's own language, by its English name ("French"), or '' when it
 *  can't be told. */
export function deviceLanguage(
  tag: string | undefined = typeof navigator !== 'undefined' ? navigator.language : undefined,
): string {
  if (!tag) return ''
  try {
    const base = tag.split('-')[0]
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(base) ?? ''
    // An unknown code comes back as itself.
    return name.toLowerCase() === base.toLowerCase() ? '' : name
  } catch {
    return ''
  }
}

/** What to offer as the meaning language for a deck in `language`: English for
 *  every language but English itself, where it is the phone's own language —
 *  or French, when the phone is in English too. */
export function suggestedMeaningLanguage(language: string, device = deviceLanguage()): string {
  if (!isEnglish(language)) return DEFAULT_MEANING_LANGUAGE
  return !device || isEnglish(device) ? ENGLISH_DECK_FALLBACK : device
}

/** True when a deck would explain a language in itself. */
export function sameLanguage(a: string, b: string): boolean {
  const x = a.trim().toLowerCase()
  const y = b.trim().toLowerCase()
  if (!x || !y) return false
  if (x === y) return true
  const code = langCodeFor(x)
  return code !== null && code === langCodeFor(y)
}
