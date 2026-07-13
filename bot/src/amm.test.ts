import { describe, expect, it } from 'vitest'

import { getAmountOut, optimalTwoPoolArb } from './amm'

describe('getAmountOut', () => {
  it('matches the Uniswap V2 formula for a known case', () => {
    // 1000 in, reserves 1e6/1e6, 0.3% fee → 996.006... floor
    const out = getAmountOut(1000n, 1_000_000n, 1_000_000n, 30n)
    expect(out).toBe(996n)
  })

  it('returns 0 on degenerate inputs', () => {
    expect(getAmountOut(0n, 1n, 1n, 30n)).toBe(0n)
    expect(getAmountOut(1n, 0n, 1n, 30n)).toBe(0n)
  })
})

describe('optimalTwoPoolArb', () => {
  const fee = 30n

  it('finds no profit when both pools are priced equally', () => {
    const r = optimalTwoPoolArb(
      { reserveIn: 1_000_000n, reserveOut: 1_000_000n, feeBps: fee },
      { reserveIn: 1_000_000n, reserveOut: 1_000_000n, feeBps: fee },
    )
    expect(r.profit <= 0n).toBe(true)
  })

  it('finds a profitable size when X is cheaper on the buy pool', () => {
    // buy pool: lots of X (X cheap in Y). sell pool: little X (X dear in Y).
    const buy = { reserveIn: 1_000_000n, reserveOut: 2_000_000n, feeBps: fee } // Y->X, X cheap
    const sell = { reserveIn: 1_000_000n, reserveOut: 1_000_000n, feeBps: fee } // X->Y
    const r = optimalTwoPoolArb(buy, sell)
    expect(r.profit > 0n).toBe(true)
    expect(r.amountIn > 0n).toBe(true)
    // profit at the optimum beats profit at half and double the size (unimodal peak)
    const profitAt = (yIn: bigint) => {
      const x = getAmountOut(yIn, buy.reserveIn, buy.reserveOut, fee)
      return getAmountOut(x, sell.reserveIn, sell.reserveOut, fee) - yIn
    }
    expect(r.profit >= profitAt(r.amountIn / 2n)).toBe(true)
    expect(r.profit >= profitAt(r.amountIn * 2n)).toBe(true)
  })

  it('fee erodes profit (higher fee → not more profit)', () => {
    const buy = { reserveIn: 1_000_000n, reserveOut: 2_000_000n, feeBps: 30n }
    const sell = { reserveIn: 1_000_000n, reserveOut: 1_000_000n, feeBps: 30n }
    const lowFee = optimalTwoPoolArb(buy, sell).profit
    const highFee = optimalTwoPoolArb(
      { ...buy, feeBps: 100n },
      { ...sell, feeBps: 100n },
    ).profit
    expect(lowFee >= highFee).toBe(true)
  })
})
