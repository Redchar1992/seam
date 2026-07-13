import type { Address, Hex } from 'viem'

export type DexKind = 'univ2' | 'univ3' | 'orderbook' // univ2 handled by amm.ts; others via simulate

/** A pool in the live graph. reserve0/1 kept fresh from Sync events (univ2). */
export interface Pool {
  address: Address
  dex: string // router/protocol id, must map to an allowlisted executor target
  kind: DexKind
  token0: Address
  token1: Address
  reserve0: bigint
  reserve1: bigint
  feeBps: bigint
  updatedBlock: bigint
}

/** A pair key, tokens sorted so both DEXs' pools collide on the same key. */
export type PairKey = `${Address}:${Address}`

/** A detected opportunity, before simulation confirms it. */
export interface Candidate {
  pair: PairKey
  buyPool: Address // where the base token is cheaper
  sellPool: Address
  loanToken: Address // the numeraire we borrow and repay
  amountIn: bigint
  grossProfit: bigint // from amm math, before gas/slippage/real simulation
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
