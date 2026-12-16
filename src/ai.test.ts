import { describe, expect, it } from 'vitest'
import {
  insertBeforeLastParagraph,
  ApiError,
  chunkForRewrite,
  worthRetrying,
  isRefusal,
  trimForRetry,
  unsuitableForStory,
  buildGenerateCardsPrompt,
  buildDialogueBrief,
  buildGlossaryPrompt,
  levelSpec,
  bandFor,
  ZH_SPOKEN_RULES,
  GLOSSARY_CHUNK_WORDS,
  ZH_GLOSSARY_CHUNK_WORDS,
  ZH_GLOSSARY_CHUNK_CHARS,
  SIMPLIFY_CHUNK_WORDS,
  groupParagraphs,
  clipWords,
  splitForGlossary,
  swappedWords,
  requiresRoman,
  cardsSchemaFor,
  glossarySchemaFor,
  defineSchemaFor,
  defineManySchemaFor,
} from './ai'
import { countWords } from './text'

/** A paragraph of roughly `n` words, distinct enough to spot in a chunk. */
function para(n: number, tag: string): string {
  return Array.from({ length: n }, (_, i) => `${tag}${i}`).join(' ') + '.'
}

describe('splitForGlossary', () => {
  it('leaves a short story in one piece', () => {
    const story = `${para(40, 'a')}\n\n${para(40, 'b')}`
    expect(splitForGlossary(story, 'id')).toEqual([story])
  })

  it('keeps every chunk within the budget', () => {
    const story = Array.from({ length: 8 }, (_, i) => para(180, `p${i}_`)).join('\n\n')
    const chunks = splitForGlossary(story, 'id')
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(countWords(chunk, 'id')).toBeLessThanOrEqual(GLOSSARY_CHUNK_WORDS)
    }
  })

  it('loses no words — every chunk word is in the original, and none go missing', () => {
    const story = Array.from({ length: 6 }, (_, i) => para(150, `p${i}_`)).join('\n\n')
    const chunks = splitForGlossary(story, 'id')
    expect(chunks.reduce((n, c) => n + countWords(c, 'id'), 0)).toBe(countWords(story, 'id'))
  })

  it('splits a single oversized paragraph on sentence boundaries', () => {
    // One paragraph, no blank lines, far past the budget — the fallback path.
    const sentences = Array.from({ length: 12 }, (_, i) => para(90, `s${i}_`)).join(' ')
    const chunks = splitForGlossary(sentences, 'id')
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(countWords(chunk, 'id')).toBeLessThanOrEqual(GLOSSARY_CHUNK_WORDS)
    }
  })

  it('never returns nothing, whatever it is handed', () => {
    expect(splitForGlossary('', 'id')).toEqual([''])
    expect(splitForGlossary('halo', 'id')).toEqual(['halo'])
  })

  it('splits Chinese dialogues into smaller character-bounded chunks', () => {
    const turn = '服务员：不好意思啊帅哥，今天店里人特别多，小程序刚才有点卡，先喝口茶等一会儿。'
    const dialogue = Array.from({ length: 12 }, () => turn).join('\n\n')
    const chunks = splitForGlossary(dialogue, 'zh')
    expect(chunks.length).toBeGreaterThan(2)
    for (const chunk of chunks) {
      expect(countWords(chunk, 'zh')).toBeLessThanOrEqual(ZH_GLOSSARY_CHUNK_WORDS)
      expect(chunk.replace(/\s+/g, '').length).toBeLessThanOrEqual(ZH_GLOSSARY_CHUNK_CHARS)
    }
    expect(chunks.join('\n\n')).toBe(dialogue)
  })

  it('splits a single oversized Chinese paragraph on Chinese punctuation', () => {
    const sent = '我们刚才在门口扫码取号，结果一直显示网络开小差，不知道里面还有没有空桌！'
    const bigPara = Array.from({ length: 10 }, () => sent).join('')
    const chunks = splitForGlossary(bigPara, 'zh')
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(chunk.replace(/\s+/g, '').length).toBeLessThanOrEqual(ZH_GLOSSARY_CHUNK_CHARS)
    }
    expect(chunks.join('')).toBe(bigPara)
  })
})

describe('buildGlossaryPrompt', () => {
  it('omits deck words from the prompt and includes Chinese word boundary rules', () => {
    const prompt = buildGlossaryPrompt({
      language: 'Chinese',
      chunk: '服务员：不好意思啊，小程序刚才有点卡。',
      isExtract: true,
      characterNames: ['小陈'],
      alreadyGlossed: ['不好意思'],
    })
    expect(prompt).toContain('CHINESE WORD BOUNDARIES')
    expect(prompt).toContain('SKIP these words')
    expect(prompt).toContain('小陈')
    expect(prompt).not.toContain('word bank:')
  })
})

describe('groupParagraphs', () => {
  // The simplification pass replaces the story with the joined chunks, so a
  // split that cannot be rejoined faithfully would silently reshape the prose.
  it('rejoins to exactly the original story', () => {
    const story = Array.from({ length: 9 }, (_, i) => para(120, `p${i}_`)).join('\n\n')
    expect(groupParagraphs(story, 'id', SIMPLIFY_CHUNK_WORDS).join('\n\n')).toBe(story)
  })

  it('never splits a paragraph, even one over the budget', () => {
    // A single paragraph past the budget has to survive whole: half a paragraph
    // handed to the editor would come back edited as if it were the end of one.
    const huge = para(900, 'big')
    expect(groupParagraphs(huge, 'id', SIMPLIFY_CHUNK_WORDS)).toEqual([huge])
  })

  it('stays inside the budget wherever the paragraphs allow it', () => {
    const story = Array.from({ length: 9 }, (_, i) => para(120, `p${i}_`)).join('\n\n')
    const chunks = groupParagraphs(story, 'id', SIMPLIFY_CHUNK_WORDS)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(countWords(chunk, 'id')).toBeLessThanOrEqual(SIMPLIFY_CHUNK_WORDS)
    }
  })

  it('never returns nothing, whatever it is handed', () => {
    expect(groupParagraphs('', 'id', SIMPLIFY_CHUNK_WORDS)).toEqual([''])
    expect(groupParagraphs('halo', 'id', SIMPLIFY_CHUNK_WORDS)).toEqual(['halo'])
  })
})

describe('swappedWords', () => {
  it('counts the distinct words the pass removed', () => {
    const before = 'Mata tetua itu menatap tajam ke arah tas.'
    const after = 'Mata orang tua itu melihat ke arah tas.'
    // tetua, menatap and tajam are gone; "orang" arriving does not count.
    expect(swappedWords(before, after, 'id')).toBe(3)
  })

  it('reports nothing when the pass changed nothing', () => {
    const text = 'Dia pergi ke pasar dan membeli nasi.'
    expect(swappedWords(text, text, 'id')).toBe(0)
  })

  it('ignores punctuation and case', () => {
    expect(swappedWords('Dia pergi.', 'dia pergi!', 'id')).toBe(0)
  })
})

describe('insertBeforeLastParagraph', () => {
  it('keeps the last paragraph last', () => {
    expect(insertBeforeLastParagraph('One.\n\nTwo.\n\nWhy?', 'More.')).toBe('One.\n\nTwo.\n\nMore.\n\nWhy?')
  })

  it('appends when there is only one paragraph', () => {
    expect(insertBeforeLastParagraph('Only.', 'More.')).toBe('Only.\n\nMore.')
  })

  it('leaves the text alone when nothing was added', () => {
    expect(insertBeforeLastParagraph('One.\n\nWhy?\n', '  ')).toBe('One.\n\nWhy?')
  })
})

describe('clipWords', () => {
  it('leaves a text within the limit alone', () => {
    expect(clipWords('a cat eats rice', 50)).toBe('a cat eats rice')
  })

  it('cuts at the limit and says so', () => {
    expect(clipWords('one two three four five', 3)).toBe('one two three…')
  })

  it('normalises stray whitespace and survives an empty summary', () => {
    expect(clipWords('  one   two  ', 5)).toBe('one two')
    expect(clipWords('', 5)).toBe('')
  })
})

describe('worthRetrying', () => {
  it('retries what time or load caused', () => {
    for (const status of [429, 500, 502, 503, 504]) {
      expect(worthRetrying(new ApiError(status, 'nope'))).toBe(true)
    }
    // A network blip never reached the server — worth one more go.
    expect(worthRetrying(new TypeError('Failed to fetch'))).toBe(true)
  })

  it('does not make the reader wait through a failure that will repeat', () => {
    for (const status of [400, 401, 403, 404]) {
      expect(worthRetrying(new ApiError(status, 'nope'))).toBe(false)
    }
  })
})

describe('chunkForRewrite', () => {
  const rejoin = (chunks: { text: string; sep: string }[]) =>
    chunks.map((c) => c.sep + c.text).join('')

  it('reproduces the story exactly when it is joined back up', () => {
    const story = Array.from({ length: 5 }, (_, i) => para(120, `p${i}_`)).join('\n\n')
    expect(rejoin(chunkForRewrite(story, 'id', 200))).toBe(story)
  })

  it('splits a story written as one huge paragraph, and joins it back as one', () => {
    // What a model actually returned: 999 words, no blank line anywhere. Left
    // whole it would go through the rewrite in a single call.
    const oneBlock = Array.from({ length: 40 }, (_, i) => `Ini kalimat nomor ${i} di sini.`).join(' ')
    const chunks = chunkForRewrite(oneBlock, 'id', 60)
    expect(chunks.length).toBeGreaterThan(1)
    expect(rejoin(chunks)).toBe(oneBlock)
    // Every join inside the paragraph is a space, never a new paragraph.
    expect(chunks.slice(1).every((c) => c.sep === ' ')).toBe(true)
  })

  it('keeps every chunk inside the budget where the text allows it', () => {
    const story = Array.from({ length: 6 }, (_, i) => para(150, `p${i}_`)).join('\n\n')
    for (const c of chunkForRewrite(story, 'id', 200)) {
      expect(countWords(c.text, 'id')).toBeLessThanOrEqual(200)
    }
  })

  it('loses no words', () => {
    const story = `${para(300, 'a')}\n\n${para(90, 'b')}\n\n${para(200, 'c')}`
    const chunks = chunkForRewrite(story, 'id', 150)
    expect(chunks.reduce((n, c) => n + countWords(c.text, 'id'), 0)).toBe(countWords(story, 'id'))
  })
})

describe('isRefusal', () => {
  it('is only the server\'s refusal answer', () => {
    expect(isRefusal(new ApiError(422, 'Gemini refused the request'))).toBe(true)
    expect(isRefusal(new ApiError(500, 'boom'))).toBe(false)
    expect(isRefusal(new Error('offline'))).toBe(false)
  })
})

describe('trimForRetry', () => {
  const bible = {
    logline: 'x',
    cast: [{ name: 'Sari', role: 'lead', wants: 'answers', secret: 'something dark' }],
    places: [],
    facts: ['a fact'],
    openThreads: ['a question'],
  }
  const story = ['one.', 'two.', 'three.', 'four.', 'five.'].join('\n\n')

  it('keeps only the closing paragraphs, and marks the cut', () => {
    expect(trimForRetry({ title: 't', story }).story).toBe('[…]\n\nthree.\n\nfour.\n\nfive.')
  })

  it('leaves a short part whole', () => {
    expect(trimForRetry({ title: 't', story: 'one.\n\ntwo.' }).story).toBe('one.\n\ntwo.')
  })

  it('drops the cast\'s secrets and keeps everything else', () => {
    const out = trimForRetry({ title: 't', story, bible, direction: 'go on' })
    expect(out.bible?.cast).toEqual([{ name: 'Sari', role: 'lead', wants: 'answers' }])
    expect(out.bible?.facts).toEqual(['a fact'])
    expect(out.direction).toBe('go on')
    expect(out.title).toBe('t')
  })
})

describe('unsuitableForStory', () => {
  it('keeps written-register words out of every Indonesian story', () => {
    expect(unsuitableForStory('tersebut', 'Indonesian', 'standard')).toBe(true)
  })

  it('keeps standard forms out of casual and friend-told stories only', () => {
    expect(unsuitableForStory('saya', 'Indonesian', 'standard')).toBe(false)
    expect(unsuitableForStory('saya', 'Indonesian', 'casual')).toBe(true)
    expect(unsuitableForStory('Anda', 'Indonesian', 'friend')).toBe(true)
    expect(unsuitableForStory('pasar', 'Indonesian', 'friend')).toBe(false)
  })

  it('leaves other languages alone', () => {
    expect(unsuitableForStory('saya', 'Malay', 'casual')).toBe(false)
  })
})

describe('buildGenerateCardsPrompt', () => {
  const zhDeck = { id: 1, name: 'China Trip', language: 'Chinese', createdAt: 0 }
  const idDeck = { id: 2, name: 'Indo', language: 'Indonesian', createdAt: 0 }

  it('includes topic, exclusions, and romanization rules', () => {
    const prompt = buildGenerateCardsPrompt({
      deck: zhDeck,
      existingWords: ['挂号'],
      blacklistedWords: ['你好'],
      topic: 'hospital checkup',
      level: 'basics',
    })
    expect(prompt).toContain('hospital checkup')
    expect(prompt).toContain('挂号, 你好')
    expect(prompt).toContain('Hanyu Pinyin')
    expect(prompt).toContain(ZH_SPOKEN_RULES[0])
  })

  it('skips elementary basics and stresses 口语 for colloquial and domain levels in Chinese', () => {
    const colloquial = buildGenerateCardsPrompt({
      deck: zhDeck,
      existingWords: [],
      blacklistedWords: [],
      level: 'colloquial',
    })
    expect(colloquial).toContain('already conversational')
    expect(colloquial).toContain('Skip HSK 1–3 basics')

    const domain = buildGenerateCardsPrompt({
      deck: zhDeck,
      existingWords: [],
      blacklistedWords: [],
      topic: 'gym membership',
      level: 'domain',
    })
    expect(domain).toContain('gym membership')
    expect(domain).toContain('specific to this exact real-world situation')
    expect(domain).toContain('Skip obvious HSK 1–3 basics')
  })

  it('keeps non-Chinese decks free of Chinese-specific rules', () => {
    const prompt = buildGenerateCardsPrompt({
      deck: idDeck,
      existingWords: [],
      blacklistedWords: [],
      level: 'colloquial',
    })
    expect(prompt).not.toContain('HSK')
    expect(prompt).not.toContain(ZH_SPOKEN_RULES[0])
  })
})

describe('buildDialogueBrief', () => {
  it('includes realistic friction, Chinese speaker formatting, 口语 rules, and target words', () => {
    const prompt = buildDialogueBrief({
      language: 'Chinese',
      topic: 'negotiating a gym membership',
      lengthWords: 400,
      level: 'colloquial',
      targetWords: ['办卡', '私教'],
    })
    expect(prompt).toContain('negotiating a gym membership')
    expect(prompt).toContain('400 words')
    expect(prompt).toContain('REALISTIC FRICTION & TWISTS')
    expect(prompt).toContain('前台：…')
    expect(prompt).toContain('办卡, 私教')
    expect(prompt).toContain('NEVER include pronouns or generic role labels')
    expect(prompt).toContain(ZH_SPOKEN_RULES[0])
  })

  it('adjusts guidance across everyday, colloquial, and native levels', () => {
    const everyday = buildDialogueBrief({
      language: 'Indonesian',
      topic: 'buying medicine',
      lengthWords: 300,
      level: 'everyday',
    })
    const native = buildDialogueBrief({
      language: 'Indonesian',
      topic: 'buying medicine',
      lengthWords: 300,
      level: 'native',
    })
    expect(everyday).toContain('Everyday (~2,000 common words)')
    expect(everyday).toContain('Receptionist: …')
    expect(everyday).not.toContain(ZH_SPOKEN_RULES[0])
    expect(native).toContain('Unfiltered native')
  })
})

describe('romanization schema requirements', () => {
  it('identifies non-Latin languages that require romanization', () => {
    expect(requiresRoman('Chinese')).toBe(true)
    expect(requiresRoman('Mandarin')).toBe(true)
    expect(requiresRoman('Japanese')).toBe(true)
    expect(requiresRoman('Korean')).toBe(true)
    expect(requiresRoman('Indonesian')).toBe(false)
    expect(requiresRoman('Spanish')).toBe(false)
  })

  it('requires roman in zh schemas and omits it from required in id schemas', () => {
    expect(glossarySchemaFor('Chinese').properties.glossary.items.required).toContain('roman')
    expect(defineSchemaFor('Chinese').required).toContain('roman')
    expect(defineManySchemaFor('Chinese').properties.items.items.required).toContain('roman')
    expect(cardsSchemaFor('Chinese').properties.cards.items.required).toContain('roman')

    expect(glossarySchemaFor('Indonesian').properties.glossary.items.required).not.toContain('roman')
    expect(defineSchemaFor('Indonesian').required).not.toContain('roman')
    expect(defineManySchemaFor('Indonesian').properties.items.items.required).not.toContain('roman')
    expect(cardsSchemaFor('Indonesian').properties.cards.items.required).not.toContain('roman')
  })
})

describe('levelSpec with script format', () => {
  it('omits quotation marks and uses Indonesian everyday script rules in casual script mode', () => {
    const spec = levelSpec('Indonesian', bandFor(2), 'story', 'casual', 'script')
    expect(spec).not.toContain('dialogue in “…”')
    expect(spec).toContain('CASUAL SPOKEN SCRIPT')
    expect(spec).toContain('seriusan?')
    expect(spec).toContain('patungan')
    expect(spec).not.toContain('Narration between the dialogue stays plain')
  })

  it('ignores friend-narrator framing in script mode and supports Chinese and generic languages', () => {
    const idFriend = levelSpec('Indonesian', bandFor(2), 'story', 'friend', 'script')
    expect(idFriend).not.toContain('TOLD BY A FRIEND')
    expect(idFriend).toContain('CASUAL SPOKEN SCRIPT')

    const zhScript = levelSpec('Chinese', bandFor(2), 'story', 'casual', 'script')
    expect(zhScript).toContain(ZH_SPOKEN_RULES[0])
    expect(zhScript).not.toContain('dialogue in “…”')

    const esScript = levelSpec('Spanish', bandFor(2), 'story', 'casual', 'script')
    expect(esScript).toContain('CASUAL SPOKEN SCRIPT')
    expect(esScript).not.toContain('dialogue in “…”')
  })
})
