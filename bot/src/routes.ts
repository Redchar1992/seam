import type { Address } from 'viem'

import type { Candidate, Hop, Pool, Route } from './types'

/** Build a route hop from a pool + the token going in. Carries what simulate needs to quote it. */
export function hopFromPool(pool: Pool, tokenIn: Address): Hop {
  const inIs0 = pool.token0.toLowerCase() === tokenIn.toLowerCase()
  const tokenOut = inIs0 ? pool.token1 : pool.token0
  const base: Hop = { pool: pool.address, dex: pool.dex, kind: pool.kind, tokenIn, tokenOut }
  if (pool.kind === 'univ2') {
    return {
      ...base,
      reserveIn: inIs0 ? pool.reserve0 : pool.reserve1,
      reserveOut: inIs0 ? pool.reserve1 : pool.reserve0,
      feeBps: pool.feeBps,
    }
  }
  // univ3
  return { ...base, ...(pool.quoter ? { quoter: pool.quoter } : {}), ...(pool.v3Fee != null ? { v3Fee: pool.v3Fee } : {}) }
}

/**
 * Turn a 2-hop candidate into a Route: borrow loanToken → buy `other` on buyPool →
 * sell `other` for loanToken on sellPool. Works across pool kinds (v2/v3 mixed).
 */
export function buildTwoHopRoute(
  candidate: Candidate,
  poolsByAddress: Map<Address, Pool>,
): Route | undefined {
  const buy = poolsByAddress.get(candidate.buyPool)
  const sell = poolsByAddress.get(candidate.sellPool)
  if (!buy || !sell) return undefined

  const hop1 = hopFromPool(buy, candidate.loanToken) // loanToken -> other
  const hop2 = hopFromPool(sell, hop1.tokenOut) // other -> loanToken
  if (hop2.tokenOut.toLowerCase() !== candidate.loanToken.toLowerCase()) return undefined // not a cycle

  return { loanToken: candidate.loanToken, amountIn: candidate.amountIn, hops: [hop1, hop2] }
}
