import { describe, expect, it } from 'vitest'
import { buildLexicon, countWords, defKey, nameTokens, splitSentences, tokenizeWords } from './text'

describe('defKey', () => {
  it('lowercases and strips surrounding punctuation', () => {
    expect(defKey('Halo,')).toBe('halo')
    expect(defKey('“Budi”')).toBe('budi')
    expect(defKey('mother.')).toBe('mother')
  })

  it('keeps word-internal punctuation, which Indonesian needs', () => {
    expect(defKey('buku-buku')).toBe('buku-buku')
    expect(defKey("I'll")).toBe("i'll")
  })

  it('returns empty for tokens with no letters or digits', () => {
    expect(defKey('—')).toBe('')
    expect(defKey('   ')).toBe('')
    expect(defKey('...')).toBe('')
  })
})

describe('tokenizeWords', () => {
  it('round-trips a spaced language exactly', () => {
    const text = 'Halo, saya mau beli buah sekarang.'
    expect(tokenizeWords(text, 'id').join('')).toBe(text)
  })

  it('round-trips a spaceless script exactly', () => {
    const text = 'ผมชอบกินข้าว'
    expect(tokenizeWords(text, 'th').join('')).toBe(text)
  })

  it('round-trips Chinese dialogue text with lexicon segmentation', () => {
    const text =
      '小陈：服务员，你好！怎么老显示网络开小差啊？不好意思，小程序的基站有点卡，折腾了。'
    const lex = buildLexicon({
      names: ['小陈'],
      glossary: ['开小差', '小程序', '基站', '折腾', '有点'],
      deck: ['服务员', '你好', '怎么', '显示', '网络', '不好意思'],
    })
    const tokens = tokenizeWords(text, 'zh', lex)
    expect(tokens.join('')).toBe(text)
    expect(tokens).toContain('小陈')
    expect(tokens).toContain('服务员')
    expect(tokens).toContain('开小差')
    expect(tokens).toContain('小程序')
    expect(tokens).toContain('基站')
    expect(tokens).toContain('折腾')
  })

  it('keeps multi-character deck words intact despite spurious 1-char glossary entries', () => {
    const text = '服务员怎么现在才来显示网络不好意思'
    const lex = buildLexicon({
      glossary: ['服', '务', '员', '怎', '么'],
      deck: ['服务员', '怎么', '现在', '显示', '网络', '不好意思'],
    })
    const tokens = tokenizeWords(text, 'zh', lex)
    expect(tokens.join('')).toBe(text)
    expect(tokens).toEqual(['服务员', '怎么', '现在', '才', '来', '显示', '网络', '不好意思'])
  })

  it('keeps multi-character glossary compounds intact over single-char deck words', () => {
    const text = '手机扫码取号小程序开小差基站折腾'
    const lex = buildLexicon({
      glossary: ['扫码', '取号', '小程序', '开小差', '基站', '折腾'],
      deck: ['扫', '码', '取', '号', '小', '程序', '开', '差', '基', '站'],
    })
    const tokens = tokenizeWords(text, 'zh', lex)
    expect(tokens.join('')).toBe(text)
    expect(tokens).toEqual(['手机', '扫码', '取号', '小程序', '开小差', '基站', '折腾'])
  })

  it('keeps mixed ASCII and Hanzi terms intact', () => {
    const text = '我花了100块连WiFi密码和B超报告'
    const lex = buildLexicon({
      glossary: ['100块', 'WiFi密码', 'B超'],
      deck: ['我', '花', '了', '连', '和', '报告'],
    })
    const tokens = tokenizeWords(text, 'zh', lex)
    expect(tokens.join('')).toBe(text)
    expect(tokens).toContain('100块')
    expect(tokens).toContain('WiFi密码')
    expect(tokens).toContain('B超')
  })

  it('uses base lexicon for multi-char words on empty decks and beats 1-char glossary splits', () => {
    const base = new Set(['香菜', '过敏', '甜品', '结账', '服务员'])
    const text = '服务员说香菜过敏的话甜品免单结账'
    const lexEmpty = buildLexicon({ base })
    const tokensEmpty = tokenizeWords(text, 'zh', lexEmpty)
    expect(tokensEmpty.join('')).toBe(text)
    expect(tokensEmpty).toContain('服务员')
    expect(tokensEmpty).toContain('香菜')
    expect(tokensEmpty).toContain('过敏')
    expect(tokensEmpty).toContain('甜品')
    expect(tokensEmpty).toContain('结账')

    // Poisoned 1-char glossary entries must not break multi-char base words,
    // while multi-char glossary & names still outrank base entries.
    const lexPoisoned = buildLexicon({
      names: ['小陈'],
      glossary: ['香', '菜', '过', '敏', '开小差', '小程序'],
      base,
    })
    const tokens = tokenizeWords('小陈对香菜过敏，小程序开小差了', 'zh', lexPoisoned)
    expect(tokens.join('')).toBe('小陈对香菜过敏，小程序开小差了')
    expect(tokens).toContain('小陈')
    expect(tokens).toContain('香菜')
    expect(tokens).toContain('过敏')
    expect(tokens).toContain('小程序')
    expect(tokens).toContain('开小差')
  })
})

describe('nameTokens', () => {
  it('keeps spaceless names whole without splitting single characters', () => {
    const names = nameTokens(['小陈'], 'zh')
    expect(names.has('小陈')).toBe(true)
    expect(names.has('小')).toBe(false)
    expect(names.has('陈')).toBe(false)
  })

  it('splits spaced multi-word names into parts', () => {
    const names = nameTokens(['Budi Santoso'], 'id')
    expect(names.has('budi')).toBe(true)
    expect(names.has('santoso')).toBe(true)
  })
})

describe('splitSentences', () => {
  it('round-trips, losing nothing', () => {
    const text = 'Saya mau beli buah. Berapa harganya? Mahal sekali!'
    expect(splitSentences(text, 'id').join('')).toBe(text)
  })

  it('splits on terminators', () => {
    expect(splitSentences('Satu. Dua? Tiga!', 'id')).toHaveLength(3)
  })

  it('returns nothing for empty input', () => {
    expect(splitSentences('', 'id')).toEqual([])
  })

  // Round-tripping is the contract, so whitespace-only input comes back as it
  // went in rather than being swallowed.
  it('preserves whitespace-only input', () => {
    expect(splitSentences('   ', 'id').join('')).toBe('   ')
  })
})

describe('countWords', () => {
  it('counts words, not whitespace or punctuation', () => {
    expect(countWords('Halo, saya mau beli buah sekarang.', 'id')).toBe(6)
    expect(countWords('  ', 'id')).toBe(0)
    expect(countWords('— … —', 'id')).toBe(0)
  })
})
