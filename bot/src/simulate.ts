import type { PublicClient } from 'viem'

import { getAmountOut } from './amm'
import type { Route, SimResult } from './types'
import { quoteV3ExactInput } from './v3'

export interface SimulateOpts {
  /** Flash-loan premium in bps (Aave/HyperLend > 0; Morpho/Balancer 0-fee = 0). */
  flashPremiumBps: bigint
  /** Gas units the on-chain run() is expected to cost (calibrate from a real run). */
  gasEstimate: bigint
  gasPriceWei: bigint
  /** Required net profit floor in loanToken after owed + gas (the real go/no-go). */
  minNetProfit: bigint
}

/**
 * The real gate before submission. Walks the route computing actual output per hop —
 * univ2 hops off cached reserves (cheap, no RPC), univ3 hops via QuoterV2 (one eth_call each) —
 * then subtracts the flash premium and gas. netProfit is denominated in loanToken.
 *
 * This is where the V3/CL path lands: HyperEVM's liquidity is in V3, so a route almost always
 * has a V3 hop that must be quoted live, not approximated from reserves.
 *
 * Honeypot note: a positive simulated profit is NOT proof of safety (JaredFromSubway class). The
 * on-chain profit gate + approval hygiene in ArbExecutor are the real protection; this only
 * avoids *submitting* obvious losers and sizes gas. Screen tokens off-chain (checklist v4) too.
 */
export async function simulateRoute(
  client: PublicClient,
  route: Route,
  opts: SimulateOpts,
): Promise<SimResult> {
  try {
    let amt = route.amountIn
    for (const hop of route.hops) {
      if (hop.kind === 'univ2') {
        if (hop.reserveIn == null || hop.reserveOut == null || hop.feeBps == null) {
          return fail('univ2 hop missing reserves/fee')
        }
        amt = getAmountOut(amt, hop.reserveIn, hop.reserveOut, hop.feeBps)
      } else if (hop.kind === 'univ3') {
        if (!hop.quoter || hop.v3Fee == null) return fail('univ3 hop missing quoter/fee')
        amt = await quoteV3ExactInput(client, {
          quoter: hop.quoter,
          tokenIn: hop.tokenIn,
          tokenOut: hop.tokenOut,
          amountIn: amt,
          fee: hop.v3Fee,
        })
      } else {
        return fail(`unsupported hop kind: ${hop.kind}`)
      }
      if (amt === 0n) return fail('hop returned zero out')
    }

    const finalOut = amt // back in loanToken
    const owed = route.amountIn + (route.amountIn * opts.flashPremiumBps) / 10_000n
    const gasCost = opts.gasEstimate * opts.gasPriceWei
    const netProfit = finalOut - owed - gasCost
    return { ok: netProfit > opts.minNetProfit, netProfit, gasEstimate: opts.gasEstimate }
  } catch (e) {
    return fail(String(e))
  }
}

function fail(reason: string): SimResult {
  return { ok: false, netProfit: 0n, gasEstimate: 0n, revertReason: reason }
}
