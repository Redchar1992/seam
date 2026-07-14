/**
 * Verify Hybra CL V3 (from registry) on-chain and check for a REAL cross-DEX gap vs HyperSwap:
 * quote the same 1 WHYPE→USDT0 through both quoters. If they differ beyond fees, that's arb.
 * Run: COREPACK_ENABLE_STRICT=0 tsx scripts/verify-hybra.ts
 */
import { createPublicClient, getAddress, http, parseAbi, zeroAddress } from 'viem'
import type { Address, PublicClient } from 'viem'

import { sqrtPriceX96ToPriceX96 } from '../src/v3'
import { quoteV3ExactInput } from '../src/v3'

const client: PublicClient = createPublicClient({
  transport: http(process.env.HYPEREVM_RPC_URL ?? 'https://rpc.hyperliquid.xyz/evm'),
})

const HYBRA = {
  factory: getAddress('0x2dC0Ec0F0db8bAF250eCccF268D7dFbF59346E5E'),
  router: getAddress('0x7DB3D09fF3B398A771d0e2cdE8ac612941C9E801'),
  quoter: getAddress('0x9AAa88ddd409C015F3ab3F557D3B138ec3cd66C0'),
}
const HYPERSWAP_QUOTER = getAddress('0x03A918028f22D9E1473B7959C927AD7425A45C7C')
const WHYPE = getAddress('0x5555555555555555555555555555555555555555')
const USDT0 = getAddress('0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb')

const facAbi = parseAbi(['function getPool(address,address,uint24) view returns (address)'])
const poolAbi = parseAbi([
  'function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function liquidity() view returns (uint128)',
  'function token0() view returns (address)',
])
const facGetter = parseAbi(['function factory() view returns (address)'])

async function code(a: Address): Promise<string> {
  const c = await client.getCode({ address: a }).catch(() => undefined)
  return c && c !== '0x' ? '✓code' : '✗NOCODE'
}

async function main() {
  console.log(`chainId=${await client.getChainId()}\n`)
  for (const [k, a] of Object.entries(HYBRA)) console.log(`Hybra ${k.padEnd(8)} ${a}  ${await code(a)}`)

  const qf = await client.readContract({ address: HYBRA.quoter, abi: facGetter, functionName: 'factory' }).catch(() => zeroAddress)
  console.log(`Hybra quoter.factory()=${qf}  ${qf.toLowerCase() === HYBRA.factory.toLowerCase() ? '✅ matches Hybra factory' : '⚠️ differs'}\n`)

  // WHYPE/USDT0 pools on Hybra across common tiers
  const tiers: number[] = []
  for (const fee of [100, 500, 3000, 10000]) {
    const pool = await client.readContract({ address: HYBRA.factory, abi: facAbi, functionName: 'getPool', args: [WHYPE, USDT0, fee] }).catch(() => zeroAddress)
    if (pool === zeroAddress) {
      console.log(`Hybra WHYPE/USDT0 fee=${fee}: none`)
      continue
    }
    const [s, liq, t0] = await Promise.all([
      client.readContract({ address: pool as Address, abi: poolAbi, functionName: 'slot0' }),
      client.readContract({ address: pool as Address, abi: poolAbi, functionName: 'liquidity' }),
      client.readContract({ address: pool as Address, abi: poolAbi, functionName: 'token0' }),
    ])
    const priceX96 = sqrtPriceX96ToPriceX96(s[0])
    console.log(`Hybra WHYPE/USDT0 fee=${fee} pool=${pool} liq=${liq} price≈$${((Number(priceX96) / 2 ** 96) * 1e12).toFixed(2)}`)
    if (liq > 0n) tiers.push(fee)
  }

  // Cross-DEX: quote 1 WHYPE -> USDT0 on both quoters at a shared liquid tier
  console.log('\ncross-DEX quote, 1 WHYPE -> USDT0:')
  for (const fee of tiers) {
    const [hs, hy] = await Promise.all([
      quoteV3ExactInput(client, { quoter: HYPERSWAP_QUOTER, tokenIn: WHYPE, tokenOut: USDT0, amountIn: 10n ** 18n, fee }).catch(() => 0n),
      quoteV3ExactInput(client, { quoter: HYBRA.quoter, tokenIn: WHYPE, tokenOut: USDT0, amountIn: 10n ** 18n, fee }).catch(() => 0n),
    ])
    const gapBps = hs > 0n && hy > 0n ? Number(((hs > hy ? hs - hy : hy - hs) * 10_000n) / (hs < hy ? hs : hy)) : 0
    console.log(`  fee=${fee}: HyperSwap=$${(Number(hs) / 1e6).toFixed(4)}  Hybra=$${(Number(hy) / 1e6).toFixed(4)}  gap=${gapBps}bps`)
  }
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
