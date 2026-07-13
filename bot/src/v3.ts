import { parseAbi } from 'viem'
import type { Address, PublicClient } from 'viem'

/**
 * Uniswap-V3 (concentrated-liquidity) quoting. HyperEVM's real liquidity is in HyperSwap V3, so
 * the constant-product path (amm.ts) alone misses the volume — these read live V3 state.
 *
 * Two levels:
 *  - `sqrtPriceX96ToPriceX96` / `reservesToPriceX96` — cheap spot price (Q96) for cross-kind GAP
 *    detection off cached state (no per-size RPC). V2 and V3 prices come out in the same Q96 unit
 *    so they're directly comparable for the same sorted pair.
 *  - `quoteV3ExactInput` — exact output for a size via QuoterV2 (eth_call). Used for sizing +
 *    the real route check in simulate. One RPC per quote, so gap-detect first, quote second.
 */

export const Q96 = 2n ** 96n

/** V3 slot0 sqrtPriceX96 → price of token1 per token0, as a Q96 fixed point.
 *  price = (sqrtP/2^96)^2  ⇒  priceX96 = sqrtP^2 / 2^96. */
export function sqrtPriceX96ToPriceX96(sqrtPriceX96: bigint): bigint {
  return (sqrtPriceX96 * sqrtPriceX96) >> 96n
}

/** V2 reserves → price of token1 per token0, Q96 (comparable to the V3 result for the same pair). */
export function reservesToPriceX96(reserve0: bigint, reserve1: bigint): bigint {
  if (reserve0 === 0n) return 0n
  return (reserve1 * Q96) / reserve0
}

// Standard Uniswap V3 slot0. ⚠️ Some forks reorder/rename fields — verify against HyperSwap V3.
const slot0Abi = parseAbi([
  'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
])

const quoterV2Abi = parseAbi([
  'struct QuoteExactInputSingleParams { address tokenIn; address tokenOut; uint256 amountIn; uint24 fee; uint160 sqrtPriceLimitX96; }',
  'function quoteExactInputSingle(QuoteExactInputSingleParams params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
])

/** Read a V3 pool's current spot price (token1/token0) as Q96, from slot0. */
export async function readV3PriceX96(client: PublicClient, pool: Address): Promise<bigint> {
  const s = await client.readContract({ address: pool, abi: slot0Abi, functionName: 'slot0' })
  return sqrtPriceX96ToPriceX96(s[0])
}

export interface V3QuoteParams {
  quoter: Address
  tokenIn: Address
  tokenOut: Address
  amountIn: bigint
  /** V3 fee tier as the native uint24 (500 = 0.05%, 3000 = 0.30%, 10000 = 1%). */
  fee: number
}

/** Exact output for `amountIn` via QuoterV2. It's non-view (reverts to return data), so this
 *  goes through eth_call (simulateContract). Same pattern as defi-risk-kit's uniswapV3Quoter. */
export async function quoteV3ExactInput(client: PublicClient, p: V3QuoteParams): Promise<bigint> {
  const { result } = await client.simulateContract({
    address: p.quoter,
    abi: quoterV2Abi,
    functionName: 'quoteExactInputSingle',
    args: [
      {
        tokenIn: p.tokenIn,
        tokenOut: p.tokenOut,
        amountIn: p.amountIn,
        fee: p.fee,
        sqrtPriceLimitX96: 0n,
      },
    ],
  })
  return result[0]
}
