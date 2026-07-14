/**
 * Verify the HyperSwap V3 QuoterV2 from achillesbro/arbitrage registry, and LIVE-TEST our own
 * quoteV3ExactInput against it. Closes the V3 exact-input loop.
 * Run: COREPACK_ENABLE_STRICT=0 tsx scripts/verify-quoter.ts
 */
import { createPublicClient, getAddress, http, parseAbi } from 'viem'
import type { Address, PublicClient } from 'viem'

import { quoteV3ExactInput } from '../src/v3'

const client: PublicClient = createPublicClient({
  transport: http(process.env.HYPEREVM_RPC_URL ?? 'https://rpc.hyperliquid.xyz/evm'),
})

const QUOTER = getAddress('0x03A918028f22D9E1473B7959C927AD7425A45C7C')
const V3_FACTORY = '0xB1c0fa0B789320044A6F623cFe5eBda9562602E3'.toLowerCase()
const WHYPE = getAddress('0x5555555555555555555555555555555555555555')
const USDT0 = getAddress('0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb')

async function main() {
  const code = await client.getCode({ address: QUOTER })
  console.log(`QuoterV2 ${QUOTER}  ${code && code !== '0x' ? '✓code' : '✗NOCODE'}`)

  const factory = await client.readContract({
    address: QUOTER,
    abi: parseAbi(['function factory() view returns (address)']),
    functionName: 'factory',
  })
  console.log(`  factory()=${factory}  ${factory.toLowerCase() === V3_FACTORY ? '✅ matches HyperSwap V3 factory' : '❌ mismatch'}`)

  // LIVE test our own quoteV3ExactInput: 1 WHYPE -> USDT0 at each fee tier
  for (const fee of [500, 3000, 10000]) {
    try {
      const out = await quoteV3ExactInput(client, {
        quoter: QUOTER,
        tokenIn: WHYPE,
        tokenOut: USDT0,
        amountIn: 10n ** 18n, // 1 WHYPE
        fee,
      })
      // USDT0 has 6 decimals → human ≈ out / 1e6
      console.log(`  quote 1 WHYPE -> USDT0 @fee${fee}: ${out} raw  (≈ $${(Number(out) / 1e6).toFixed(2)})`)
    } catch (e) {
      console.log(`  quote @fee${fee}: ${String(e).slice(0, 70)}`)
    }
  }
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
