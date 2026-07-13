import type { Address, Hex } from 'viem'

export type DexKind = 'univ2' | 'univ3' | 'orderbook' // univ2 handled by amm.ts; others via simulate

/** A pool in the live graph. univ2: reserves from Sync. univ3: sqrtPriceX96 from slot0/Swap. */
export interface Pool {
  address: Address
  dex: string // router/protocol id, must map to an allowlisted executor target
  kind: DexKind
  token0: Address
  token1: Address
  reserve0: bigint // univ2
  reserve1: bigint // univ2
  feeBps: bigint // univ2 fee (bps)
  sqrtPriceX96?: bigint // univ3 spot (from slot0), for cheap cross-kind gap detection
  liquidity?: bigint // univ3 active liquidity — 0 ⇒ empty/uninitialized, prices are garbage
  v3Fee?: number // univ3 fee tier (native uint24: 500/3000/10000)
  quoter?: Address // univ3 QuoterV2 for exact sizing
  updatedBlock: bigint
}

/** A pair key, tokens sorted so both DEXs' pools collide on the same key. */
export type PairKey = `${Address}:${Address}`

/** A cross-kind price-gap flag (works V2↔V3). Sizing/sim happens after (V3 needs the quoter). */
export interface GapCandidate {
  pair: PairKey
  loanToken: Address
  poolLow: Address // `other` cheapest here → buy
  poolHigh: Address // `other` dearest here → sell
  gapBps: number
}

/** A detected opportunity, before simulation confirms it. */
export interface Candidate {
  pair: PairKey
  buyPool: Address // where the base token is cheaper
  sellPool: Address
  loanToken: Address // the numeraire we borrow and repay
  amountIn: bigint
  grossProfit: bigint // from amm math, before gas/slippage/real simulation
}

/** One hop of a route, carrying what simulate needs to quote it (v2 reserves / v3 quoter). */
export interface Hop {
  pool: Address
  dex: string
  kind: DexKind
  tokenIn: Address
  tokenOut: Address
  reserveIn?: bigint // univ2
  reserveOut?: bigint // univ2
  feeBps?: bigint // univ2
  quoter?: Address // univ3
  v3Fee?: number // univ3 fee tier
}

/** A full route: borrow loanToken, walk hops, end back in loanToken. */
export interface Route {
  loanToken: Address
  amountIn: bigint
  hops: Hop[]
}

/** An executor Plan step — mirrors contracts/ArbExecutor.sol Step. */
export interface Step {
  target: Address
  approveToken: Address
  approveAmount: bigint
  callData: Hex
}

/** Mirrors ArbExecutor.Plan. What `build` produces and `submit` sends. */
export interface Plan {
  loanToken: Address
  loanAmount: bigint
  minProfit: bigint
  profitReceiver: Address
  steps: Step[]
}

/** simulate() output — the gate before anything is submitted. */
export interface SimResult {
  ok: boolean
  netProfit: bigint // after gas + real on-chain execution
  gasEstimate: bigint
  revertReason?: string
}
