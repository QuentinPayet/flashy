import { describe, expect, it } from 'vitest'
import { getZhFreq, loadZhFreq, zhRankInfo } from './zhFreq'

describe('zhFreq', () => {
  it('loads and caches top 50,000 Chinese word rankings', async () => {
    const map = await loadZhFreq()
    expect(getZhFreq()).toBe(map)
    expect(map.size).toBe(50_000)
  })

  it('returns exact rank, tier label, and band for common and situational words', async () => {
    const map = await loadZhFreq()

    const wo = zhRankInfo(map, '我')
    expect(wo?.rank).toBe(2)
    expect(wo?.band).toBe(1)
    expect(wo?.label).toBe('#2 · top 500')
    expect(wo?.hint).toBe('2nd most common Chinese word')

    const zd = zhRankInfo(map, '知道')
    expect(zd?.rank).toBe(23)
    expect(zd?.band).toBe(1)
    expect(zd?.label).toBe('#23 · top 500')

    const bhys = zhRankInfo(map, '不好意思')
    expect(bhys?.rank).toBe(789)
    expect(bhys?.band).toBe(1)
    expect(bhys?.label).toBe('#789 · top 1k')

    const fwy = zhRankInfo(map, '服务员，')
    expect(fwy?.rank).toBe(6768)
    expect(fwy?.band).toBe(3)
    expect(fwy?.label).toBe('#6,768 · common')

    const zt = zhRankInfo(map, '折腾')
    expect(zt?.rank).toBe(9582)
    expect(zt?.band).toBe(4)
    expect(zt?.label).toBe('#9,582 · top 20k')

    const gh = zhRankInfo(map, '挂号')
    expect(gh?.rank).toBe(47392)
    expect(gh?.band).toBe(5)
    expect(gh?.label).toBe('#47,392 · uncommon')
  })

  it('marks unranked Chinese words as outside top 50,000 and skips non-Han words', async () => {
    const map = await loadZhFreq()

    expect(zhRankInfo(map, '小程序')).toEqual({
      rank: null,
      size: 50_000,
      band: 5,
      label: '50,000+ · rare',
      hint: 'Outside the 50,000 most common Chinese words',
    })

    expect(zhRankInfo(map, 'hello')).toBeNull()
    expect(zhRankInfo(map, '123')).toBeNull()
    expect(zhRankInfo(map, 'rumah')).toBeNull()
  })
})
