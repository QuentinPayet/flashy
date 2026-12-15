import { describe, expect, it } from 'vitest'
import { definable, isNumericToken } from './glossary'

describe('isNumericToken & definable', () => {
  it('excludes bare digits, decimals, percentages, currencies, and digit+unit tokens', () => {
    const nums = [
      '20',
      '2026',
      '50.000',
      '30%',
      '50块',
      '20分钟',
      '30天',
      '18岁',
      '2026年',
      '500ml',
      'Rp50000',
      'rp50.000',
      '50rb',
      'ke-2',
      '1st',
      '2nd',
      '100元',
      '3次',
    ]
    for (const n of nums) {
      expect(isNumericToken(n, 'zh'), n).toBe(true)
      expect(definable(n, 'zh'), n).toBe(false)
    }
  })

  it('excludes Chinese numerals, ordinals, fractions, and numeral+unit quantities', () => {
    const zhNums = [
      '两',
      '三',
      '十',
      '二十',
      '两百',
      '三千',
      '一万',
      '第一',
      '第二',
      '百分之二十',
      '三分之二',
      '十几',
      '两三',
      '两点',
      '两点半',
      '十点',
      '十二点',
      '两块钱',
      '十块',
      '五分钟',
      '十分钟',
      '半小时',
      '三个',
      '两个',
      '三个月',
      '两天',
      '三年',
      '一次',
      '两次',
      '二楼',
    ]
    for (const n of zhNums) {
      expect(isNumericToken(n, 'zh'), n).toBe(true)
      expect(definable(n, 'zh'), n).toBe(false)
    }
  })

  it('keeps real words and idioms containing numbers definable', () => {
    const words = [
      '一般',
      '一定',
      '一直',
      '一样',
      '一下',
      '一下子',
      '一起',
      '一点',
      '一点儿',
      '十分',
      '万一',
      '千万',
      '一块',
      '一块儿',
      '一会儿',
      '一边',
      '二手',
      '三角',
      '百货',
      '百姓',
      '半天',
      'hsk4',
      'mp3',
      'wifi6',
      '发炎',
      'minum',
    ]
    for (const w of words) {
      expect(isNumericToken(w, 'zh'), w).toBe(false)
      expect(definable(w, 'zh'), w).toBe(true)
    }
  })
})
