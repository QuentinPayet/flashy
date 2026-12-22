import { describe, expect, it } from 'vitest'
import { buildGenerateCardsPrompt, buildGlossaryPrompt, levelSpec, bandFor } from './ai'
import { buildArchitectPrompt } from './novel'
import type { Deck } from './db'
import { familyStems, rootCandidates } from './lemma'
import { sameLanguage, suggestedMeaningLanguage, meaningLanguageOf, deviceLanguage } from './meaningLanguage'
import { langCodeFor } from './speech'
import { countWords, defKey, splitSentences, tokenizeWords } from './text'

const roots = (w: string) => rootCandidates(w, 'en')

describe('English word forms', () => {
  it.each([
    ['went', 'go'], ['children', 'child'], ['better', 'good'], ['stopped', 'stop'], ['hoping', 'hope'],
    ['walked', 'walk'], ['arrived', 'arrive'], ['calling', 'call'], ['cities', 'city'], ['tried', 'try'],
    ['watches', 'watch'], ['cars', 'car'], ['happiest', 'happy'], ['biggest', 'big'], ["don't", 'do'],
    ['don’t', 'do'], ["won't", 'will'], ["she'll", 'she'], ["Tom's", 'tom'], ["it's", 'it'], ['agreed', 'agree'],
    ['houses', 'house'], ['running', 'run'], ['being', 'be'], ['making', 'make'], ['played', 'play'],
    ['opened', 'open'], ['missed', 'miss'], ['used', 'use'], ['seeing', 'see'], ['lived', 'live'],
  ])('%s → %s', (form, base) => expect(roots(form)).toContain(base))

  it.each([
    ['news', 'new'], ['evening', 'even'], ['this', 'thi'], ['his', 'hi'], ['hoping', 'hop'], ['thing', 'the'],
    ['teacher', 'teach'], ['careful', 'care'], ['need', 'ne'], ['wedding', 'wed'], ['rated', 'rat'],
    ['constructor', 'function'],
  ])('%s is not %s', (form, base) => expect(roots(form)).not.toContain(base))

  it('gathers a wider family by root', () => {
    for (const w of ['teacher', 'teaching', 'taught']) expect(familyStems(w, 'en').has('teach')).toBe(true)
    expect(familyStems('unhappily', 'en').has('happy')).toBe(true)
  })
})

describe('English text', () => {
  it('does not end a sentence at a title, a price or a.m.', () => {
    const text = 'Mr. Collins paid 3.50 at 9 a.m. on Monday. He left. Why?'
    const parts = splitSentences(text, 'en')
    expect(parts.join('')).toBe(text)
    expect(parts.map((p) => p.trim())).toEqual(['Mr. Collins paid 3.50 at 9 a.m. on Monday.', 'He left.', 'Why?'])
  })
  it('splits words joined by a dash and still rejoins', () => {
    const text = 'the door—it was open — wide'
    expect(tokenizeWords(text, 'en').join('')).toBe(text)
    expect(countWords(text, 'en')).toBe(6)
  })
  it('matches either apostrophe', () => expect(defKey('“Don’t')).toBe(defKey("don't")))
  it('knows English by its other names', () => {
    for (const n of ['English', 'British English', 'Anglais', 'Inglés']) expect(langCodeFor(n)).toBe('en')
  })
})

describe('meaning language', () => {
  const deck = { id: 1, name: 'Papa', language: 'English', meaningLanguage: 'French', createdAt: 0 } as Deck

  it('defaults to English for existing decks and to the phone for English ones', () => {
    expect(meaningLanguageOf({})).toBe('English')
    expect(suggestedMeaningLanguage('Chinese', 'French')).toBe('English')
    expect(suggestedMeaningLanguage('English', 'French')).toBe('French')
    expect(suggestedMeaningLanguage('English', 'English')).toBe('French')
    expect(deviceLanguage('fr-FR')).toBe('French')
    expect(sameLanguage('English', 'anglais')).toBe(true)
    expect(sameLanguage('English', 'French')).toBe(false)
  })
  it('asks for meanings in it', () => {
    const cards = buildGenerateCardsPrompt({ deck, existingWords: [], blacklistedWords: [] })
    expect(cards).toContain('a concise French meaning')
    expect(cards).toContain('the word in English')
    const gloss = buildGlossaryPrompt({ language: 'English', native: 'French', chunk: 'She gave up.', isExtract: false })
    expect(gloss).toContain('concise French meaning')
    expect(gloss).toContain('phrasal verb')
    expect(gloss).not.toContain('makanya')
  })
  it('writes English stories in spoken English, planned in the meaning language', () => {
    expect(levelSpec('English', bandFor(2), 'story', 'casual')).toContain('gonna')
    const plan = buildArchitectPrompt({ deck, totalChapters: 1, lengthWords: 300, register: 'casual' })
    expect(plan).toContain('Do all planning in French')
    expect(plan).toContain('ENGLISH-SPEAKING SETTING')
  })
})
