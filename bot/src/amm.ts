/**
 * Constant-product AMM math (Uniswap-V2 style), bigint-only — no floats ever touch
 * on-chain quantities. Concentrated-liquidity / orderbook venues need their own quoter
 * (route those through `simulate`, not this).
 */

/** Uniswap-V2 getAmountOut: fee applied to the input. feeBps e.g. 30 = 0.30%. */
export function getAmountOut(
  amountIn: bigint,
  reserveIn: bigint,
  reserveOut: bigint,
  feeBps: bigint,
): bigint {
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return 0n
  const amountInWithFee = amountIn * (10_000n - feeBps)
  const numerator = amountInWithFee * reserveOut
  const denominator = reserveIn * 10_000n + amountInWithFee
  return numerator / denominator
}

/** One directed leg: put `reserveIn` token in, get `reserveOut` token out. */
export interface PoolLeg {
  reserveIn: bigint
  reserveOut: bigint
  feeBps: bigint
}

/**
 * Optimal two-pool arbitrage: buy token X on `buy` (input token Y), sell X on `sell`
 * (get Y back). Returns the Y input that maximizes profit = yOut - yIn, and that profit.
 * profit(yIn) is unimodal, so we ternary-search then scan the tiny residual window.
 * (A closed form exists; this is robust and exact in bigint — optimize later if hot.)
 *
 * `buy`  must be oriented (reserveIn = Y, reserveOut = X).
 * `sell` must be oriented (reserveIn = X, reserveOut = Y).
 */
export function optimalTwoPoolArb(
  buy: PoolLeg,
  sell: PoolLeg,
): { amountIn: bigint; profit: bigint } {
  const profitOf = (yIn: bigint): bigint => {
    const x = getAmountOut(yIn, buy.reserveIn, buy.reserveOut, buy.feeBps)
    const yOut = getAmountOut(x, sell.reserveIn, sell.reserveOut, sell.feeBps)
    return yOut - yIn
  }

  let lo = 0n
  let hi = buy.reserveIn // no sensible input exceeds the pool you buy from
  while (hi - lo > 2n) {
    const m1 = lo + (hi - lo) / 3n
    const m2 = hi - (hi - lo) / 3n
    if (profitOf(m1) < profitOf(m2)) lo = m1
    else hi = m2
  }

  let bestIn = lo
  let best = profitOf(lo)
  for (let x = lo + 1n; x <= hi; x++) {
    const p = profitOf(x)
    if (p > best) {
      best = p
      bestIn = x
    }
  }
  return { amountIn: bestIn, profit: best }
}
