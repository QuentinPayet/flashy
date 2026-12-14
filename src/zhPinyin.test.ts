import { describe, expect, it } from 'vitest'
import { getZhPinyin, loadZhPinyin } from './zhPinyin'

describe('zhPinyin', () => {
  it('loads and caches a tone-marked pinyin converter for Chinese words', async () => {
    const fn = await loadZhPinyin()
    expect(getZhPinyin()).toBe(fn)

    expect(fn('服务员')).toBe('fú wù yuán')
    expect(fn('不好意思')).toBe('bù hǎo yì si')
    expect(fn('银行')).toBe('yín háng')
    expect(fn('不行')).toBe('bù xíng')
    expect(fn('折腾')).toBe('zhē teng')
    expect(fn('小陈')).toBe('xiǎo chén')
  })

  it('returns undefined for non-Han strings', async () => {
    const fn = await loadZhPinyin()
    expect(fn('hello')).toBeUndefined()
    expect(fn('123')).toBeUndefined()
    expect(fn('rumah')).toBeUndefined()
  })
})
