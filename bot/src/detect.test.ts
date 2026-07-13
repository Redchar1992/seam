import { describe, expect, it } from 'vitest'
import type { Address } from 'viem'

import { detectCrossKind, spotPriceX96 } from './detect'
import type { Pool } from './types'
import { Q96 } from './v3'

const BASE = '0x1111111111111111111111111111111111111111' as Address // token0 (sorts first)
const OTHER = '0x2222222222222222222222222222222222222222' as Address

function v2(address: string, reserve0: bigint, reserve1: bigint): Pool {
  return {
    address: address as Address,
    dex: 'x',
    kind: 'univ2',
    token0: BASE,
    token1: OTHER,
    reserve0,
    reserve1,
    feeBps: 30n,
    updatedBlock: 0n,
  }
}

function v3(address: string, sqrtPriceX96: bigint, liquidity: bigint): Pool {
  return {
    address: address as Address,
    dex: 'x',
    kind: 'univ3',
    token0: BASE,
    token1: OTHER,
    reserve0: 0n,
    reserve1: 0n,
    feeBps: 0n,
    sqrtPriceX96,
    liquidity,
    v3Fee: 500,
    updatedBlock: 0n,
  }
}

describe('detectCrossKind', () => {
  it('flags a real gap between two liquid pools', () => {
    // pool A price 1.00, pool B price 1.01 → ~100 bps
    const pools = [v2('0xaa', 1000n, 1000n), v2('0xbb', 1000n, 1010n)]
    const out = detectCrossKind(pools, [BASE], 10)
    expect(out.length).toBe(1)
    expect(out[0]!.gapBps).toBeGreaterThanOrEqual(99)
    expect(out[0]!.gapBps).toBeLessThanOrEqual(101)
  })

  it('ignores empty pools (no trustworthy price)', () => {
    const pools = [v2('0xaa', 1000n, 1000n), v2('0xbb', 0n, 0n)]
    expect(detectCrossKind(pools, [BASE], 10)).toHaveLength(0) // only one priced pool left
  })

  it('ignores V3 pools with zero liquidity (garbage price)', () => {
    // sqrtPrice implies a wild price, but liquidity 0 ⇒ filtered before it can fake a gap
    const pools = [v2('0xaa', 1000n, 1000n), v3('0xbb', 1000n * Q96, 0n)]
    expect(detectCrossKind(pools, [BASE], 10)).toHaveLength(0)
  })

  it('filters absurd gaps (broken pool, not arbitrage)', () => {
    // pool B price 1000x pool A but both "liquid" — treated as broken, above SANE_MAX_GAP_BPS
    const pools = [v2('0xaa', 1000n, 1000n), v2('0xbb', 1n, 1000n)]
    expect(detectCrossKind(pools, [BASE], 10)).toHaveLength(0)
  })

  it('requires a base token in the pair', () => {
    const noBase = '0x9999999999999999999999999999999999999999' as Address
    expect(detectCrossKind([v2('0xaa', 1000n, 1000n), v2('0xbb', 1000n, 1010n)], [noBase], 10)).toHaveLength(0)
  })
})

describe('spotPriceX96', () => {
  it('agrees for V2 and V3 at the same price', () => {
    const fromV2 = spotPriceX96(v2('0xaa', 1000n, 4000n)) // price 4
    const fromV3 = spotPriceX96(v3('0xbb', 2n * Q96, 1n)) // sqrt=2 → price 4
    expect(fromV2).toBe(fromV3)
  })
})
