import { describe, expect, it } from 'vitest'
import {
  applyGlossaryTones,
  extractTonesFromPinyin,
  getZhToneResolver,
  loadZhToneResolver,
  type ZhTone,
} from './zhTones'

describe('zhTones', () => {
  it('resolves sentence-level polyphones and spoken tone sandhi', async () => {
    const resolve = await loadZhToneResolver()
    expect(getZhToneResolver()).toBe(resolve)

    // 银行 (2-2) vs 不行 (4-2)
    expect(resolve('我去银行取钱，不行的话就明天吧。')).toEqual([
      3, 4, 2, 2, 3, 2, null, 4, 2, 5, 4, 4, 2, 1, 5, null,
    ])

    // 便宜 -> piányi (2-5)
    expect(resolve('很便宜')).toEqual([3, 2, 5])

    // Full spoken sandhi: 你好 (2-3), 看一下 (4-2-4), 还不错 (2-2-4)
    expect(resolve('你好！看一下，还不错。')).toEqual([2, 3, null, 4, 2, 4, null, 2, 2, 4, null])
  })

  it('fixes spoken 口语 polyphones and applies 3rd-tone sandhi after rules', async () => {
    const resolve = await loadZhToneResolver()

    // 长得很帅 -> 长得 (3-5)
    expect(resolve('长得很帅')).toEqual([3, 5, 3, 4])

    // 我得去买点东西 -> 我得去 (2-3-4), 买点 (2-3), 东西 (1-5)
    expect(resolve('我得去买点东西')).toEqual([2, 3, 4, 2, 3, 1, 5])

    // 跑得很快 -> 得 (5)
    expect(resolve('跑得很快')).toEqual([3, 5, 3, 4])

    // 受不了 -> 了 (3)
    expect(resolve('受不了')).toEqual([4, 4, 3])

    // 有空 / 干嘛 / 开小差
    expect(resolve('有空')).toEqual([3, 4])
    expect(resolve('干嘛')).toEqual([4, 2])
    expect(resolve('开小差')).toEqual([1, 3, 1])
  })

  it('extracts tones from spaced and concatenated pinyin strings', () => {
    expect(extractTonesFromPinyin('fú wù yuán', 3)).toEqual([2, 4, 2])
    expect(extractTonesFromPinyin('zhǎngde', 2)).toEqual([3, 5])
    expect(extractTonesFromPinyin('bù hǎoyìsi', 4)).toEqual([4, 3, 4, 5])
    expect(extractTonesFromPinyin('kāi xiǎochāi', 3)).toEqual([1, 3, 1])
    // Mismatched syllable count returns null
    expect(extractTonesFromPinyin('fú wù', 3)).toBeNull()
    expect(extractTonesFromPinyin('', 1)).toBeNull()
  })

  it('overrides true polyphones from glossary roman while preserving spoken sandhi', () => {
    // True polyphone override: glossary pins 传记 to zhuànjì (4-4) instead of chuán (2)
    expect(
      applyGlossaryTones(['传', '记'], [2, 4] as ZhTone[], 'zhuànjì'),
    ).toEqual([4, 4])

    // Spoken sandhi preserved on 不, 一, and 3rd-tone pairs even when glossary cites base tones
    expect(
      applyGlossaryTones(['不', '错'], [2, 4] as ZhTone[], 'bù cuò'),
    ).toEqual([2, 4])
    expect(
      applyGlossaryTones(['一', '下'], [2, 4] as ZhTone[], 'yī xià'),
    ).toEqual([2, 4])
    expect(
      applyGlossaryTones(['你', '好'], [2, 3] as ZhTone[], 'nǐ hǎo'),
    ).toEqual([2, 3])
    expect(
      applyGlossaryTones(['我'], [2] as ZhTone[], 'wǒ', 3),
    ).toEqual([2])
  })
})
