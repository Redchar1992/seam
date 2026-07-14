/**
 * Evaluate the REAL cross-DEX opportunity directly: WHYPE/USDT0, buy WHYPE cheap on Hybra,
 * sell dear on HyperSwap (both deep fee=500 pools). Round-trip through the real quoters at
 * several sizes via simulateRoute — the honest answer to "is the 16bps gap arbitrage?".
 * Run: COREPACK_ENABLE_STRICT=0 tsx scripts/check-cross-dex.ts
 */
import { createPublicClient, getAddress, http } from 'viem'
import type { Address, PublicClient } from 'viem'

import { simulateRoute } from '../src/simulate'
import type { Route } from '../src/types'

const client: PublicClient = createPublicClient({
  transport: http(process.env.HYPEREVM_RPC_URL ?? 'https://rpc.hyperliquid.xyz/evm'),
})

const WHYPE = getAddress('0x5555555555555555555555555555555555555555')
const USDT0 = getAddress('0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb')
const HYPERSWAP_QUOTER = getAddress('0x03A918028f22D9E1473B7959C927AD7425A45C7C')
const HYBRA_QUOTER = getAddress('0x9AAa88ddd409C015F3ab3F557D3B138ec3cd66C0')
const FLASH_PREMIUM_BPS = 5n // HyperLend Aave-style

// borrow USDT0 → buy WHYPE on Hybra (cheap) → sell WHYPE on HyperSwap (dear) → USDT0
function route(amountIn: bigint): Route {
  return {
    loanToken: USDT0,
    amountIn,
    hops: [
      { pool: '0x0' as Address, dex: 'hybra-v3', kind: 'univ3', tokenIn: USDT0, tokenOut: WHYPE, quoter: HYBRA_QUOTER, v3Fee: 500 },
      { pool: '0x0' as Address, dex: 'hyperswap-v3', kind: 'univ3', tokenIn: WHYPE, tokenOut: USDT0, quoter: HYPERSWAP_QUOTER, v3Fee: 500 },
    ],
  }
}

async function main() {
  console.log('WHYPE/USDT0 cross-DEX round-trip (buy Hybra → sell HyperSwap), fee=500 both:\n')
  for (const usd of [100, 1_000, 10_000, 50_000]) {
    const amountIn = BigInt(usd) * 1_000_000n // USDT0 6-dec
    const sim = await simulateRoute(client, route(amountIn), {
      flashPremiumBps: FLASH_PREMIUM_BPS,
      gasCostInLoanToken: 0n, // trade edge only; gas is tiny on HyperEVM but must be netted for a real go
      minNetProfit: 0n,
    })
    const net = Number(sim.netProfit) / 1e6
    console.log(
      `  $${String(usd).padStart(6)}: net ${net >= 0 ? '+' : ''}${net.toFixed(4)} USDT0` +
        `  (${((net / usd) * 10_000).toFixed(1)} bps)${sim.netProfit > 0n ? '  🟢 ARB' : ''}${sim.revertReason ? ` (${sim.revertReason})` : ''}`,
    )
  }
  console.log('\nnote: trade edge before gas. HyperEVM gas is sub-cent, but a real go-decision nets it.')
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
