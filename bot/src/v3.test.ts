import { describe, expect, it } from 'vitest'

import { Q96, reservesToPriceX96, sqrtPriceX96ToPriceX96 } from './v3'

describe('sqrtPriceX96ToPriceX96', () => {
  it('price 1:1 → 1.0 in Q96', () => {
    // sqrtPriceX96 for price 1 is exactly 2^96
    expect(sqrtPriceX96ToPriceX96(Q96)).toBe(Q96)
  })

  it('price 4:1 → 4.0 in Q96 (sqrt = 2)', () => {
    expect(sqrtPriceX96ToPriceX96(2n * Q96)).toBe(4n * Q96)
  })
})

describe('reservesToPriceX96', () => {
  it('reserves 1000/4000 → price 4.0 in Q96', () => {
    expect(reservesToPriceX96(1000n, 4000n)).toBe(4n * Q96)
  })

  it('is comparable to the V3 conversion for the same pair (4:1)', () => {
    // V2 reserves giving 4:1 and V3 sqrtPrice giving 4:1 land on the same Q96 value
    const fromV2 = reservesToPriceX96(1000n, 4000n)
    const fromV3 = sqrtPriceX96ToPriceX96(2n * Q96)
    expect(fromV2).toBe(fromV3)
  })

  it('returns 0 on empty reserve0', () => {
    expect(reservesToPriceX96(0n, 1n)).toBe(0n)
  })
})
