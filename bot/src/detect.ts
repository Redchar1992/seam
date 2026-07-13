import type { Address } from 'viem'

import { optimalTwoPoolArb } from './amm'
import type { Candidate, PairKey, Pool } from './types'
import { reservesToPriceX96, sqrtPriceX96ToPriceX96 } from './v3'

/** Spot price token1/token0 as Q96, across pool kinds — cheap cross-kind gap detection. */
export function spotPriceX96(pool: Pool): bigint {
  if (pool.kind === 'univ2') return reservesToPriceX96(pool.reserve0, pool.reserve1)
  return pool.sqrtPriceX96 != null ? sqrtPriceX96ToPriceX96(pool.sqrtPriceX96) : 0n
}

/** Relative price gap between two pools of the same pair, in bps (0 if either has no price). */
export function priceGapBps(a: Pool, b: Pool): number {
  const pa = spotPriceX96(a)
  const pb = spotPriceX96(b)
  if (pa === 0n || pb === 0n) return 0
  const hi = pa > pb ? pa : pb
  const lo = pa > pb ? pb : pa
  return Number(((hi - lo) * 10_000n) / lo)
}

export function pairKey(a: Address, b: Address): PairKey {
  return (a.toLowerCase() < b.toLowerCase()
    ? `${a.toLowerCase()}:${b.toLowerCase()}`
    : `${b.toLowerCase()}:${a.toLowerCase()}`) as PairKey
}

/**
 * 2-hop cross-DEX detection: for every pair that trades on >1 univ2-style pool, find the
 * profit-maximizing buy-cheap / sell-dear cycle. Numeraire is whichever side of the pair is
 * a configured base token (we borrow & repay that). Returns positive-gross candidates only;
 * gross ignores gas/slippage — `simulate` is the real gate.
 *
 * Concentrated-liquidity / orderbook pools are skipped here (no constant-product reserves);
 * route those through simulate-based detection later.
 */
export function detectTwoHop(pools: Pool[], baseTokens: Address[]): Candidate[] {
  const base = new Set(baseTokens.map((t) => t.toLowerCase()))
  const byPair = new Map<PairKey, Pool[]>()
  for (const p of pools) {
    if (p.kind !== 'univ2') continue
    const k = pairKey(p.token0, p.token1)
    ;(byPair.get(k) ?? byPair.set(k, []).get(k)!).push(p)
  }

  const out: Candidate[] = []
  for (const [pair, ps] of byPair) {
    if (ps.length < 2) continue
    const [t0, t1] = pair.split(':') as [Address, Address]
    // numeraire = the base-token side (the one we borrow)
    const loanToken = base.has(t0) ? t0 : base.has(t1) ? t1 : undefined
    if (!loanToken) continue
    const other = loanToken === t0 ? t1 : t0

    for (let i = 0; i < ps.length; i++) {
      for (let j = 0; j < ps.length; j++) {
        if (i === j) continue
        const buy = ps[i]! // buy `other` with `loanToken` here
        const sell = ps[j]! // sell `other` for `loanToken` here
        const buyLeg = orient(buy, loanToken)
        const sellLeg = orient(sell, other)
        const { amountIn, profit } = optimalTwoPoolArb(buyLeg, sellLeg)
        if (profit > 0n && amountIn > 0n) {
          out.push({
            pair,
            buyPool: buy.address,
            sellPool: sell.address,
            loanToken,
            amountIn,
            grossProfit: profit,
          })
        }
      }
    }
  }
  // richest first
  return out.sort((a, b) => (b.grossProfit > a.grossProfit ? 1 : -1))
}

/** Orient a pool as a directed leg: put `tokenIn` in, get the other token out. */
function orient(p: Pool, tokenIn: Address) {
  const inIs0 = p.token0.toLowerCase() === tokenIn.toLowerCase()
  return {
    reserveIn: inIs0 ? p.reserve0 : p.reserve1,
    reserveOut: inIs0 ? p.reserve1 : p.reserve0,
    feeBps: p.feeBps,
  }
}
