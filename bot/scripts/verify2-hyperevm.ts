/**
 * Round 2: verify the discovered factories, find a real WHYPE/USDT0 pool on both V2 and V3,
 * and LIVE-TEST the V3 price path (readV3PriceX96 / sqrtPriceX96ToPriceX96) against real state —
 * cross-checking the V2 and V3 spot prices for the same pair (the bot's detection primitive).
 * Run: COREPACK_ENABLE_STRICT=0 tsx scripts/verify2-hyperevm.ts
 */
import { createPublicClient, getAddress, http, parseAbi, zeroAddress } from 'viem'
import type { Address } from 'viem'

import { Q96, reservesToPriceX96, sqrtPriceX96ToPriceX96 } from '../src/v3'

const client = createPublicClient({
  transport: http(process.env.HYPEREVM_RPC_URL ?? 'https://rpc.hyperliquid.xyz/evm'),
})

const WHYPE = getAddress('0x5555555555555555555555555555555555555555')
const USDT0 = getAddress('0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb')
const V2_FACTORY = getAddress('0x724412C00059bf7d6ee7d4a1d0D5cd4de3ea1C48') // from router.factory()
const V3_FACTORY = getAddress('0xB1c0fa0B789320044A6F623cFe5eBda9562602E3') // from v3 router.factory()

const v2f = parseAbi([
  'function getPair(address,address) view returns (address)',
  'function allPairsLength() view returns (uint256)',
])
const v2p = parseAbi([
  'function getReserves() view returns (uint112,uint112,uint32)',
  'function token0() view returns (address)',
])
const v3f = parseAbi(['function getPool(address,address,uint24) view returns (address)'])
const v3p = parseAbi([
  'function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function token0() view returns (address)',
  'function fee() view returns (uint24)',
])

/** normalize a token1/token0 price so it reads regardless of which token sorted first */
function fmtQ96(priceX96: bigint): string {
  return (Number(priceX96) / Number(Q96)).toExponential(6)
}

async function main() {
  console.log(`chainId=${await client.getChainId()}\n`)

  const n = await client.readContract({ address: V2_FACTORY, abi: v2f, functionName: 'allPairsLength' })
  console.log(`V2 factory ${V2_FACTORY} allPairsLength=${n} ✅`)

  // --- V2 pair price ---
  const pair = await client.readContract({ address: V2_FACTORY, abi: v2f, functionName: 'getPair', args: [WHYPE, USDT0] })
  let v2Price = 0n
  if (pair !== zeroAddress) {
    const [r0, r1] = await client.readContract({ address: pair, abi: v2p, functionName: 'getReserves' })
    const t0 = await client.readContract({ address: pair as Address, abi: v2p, functionName: 'token0' })
    // reservesToPriceX96 expects (reserve0, reserve1) as (token0, token1)
    v2Price = reservesToPriceX96(r0, r1)
    console.log(`V2 pair ${pair}  token0=${t0}  reserves=${r0}/${r1}  priceX96(t1/t0)=${fmtQ96(v2Price)}`)
  } else {
    console.log('V2 pair: none for WHYPE/USDT0')
  }

  // --- V3 pool price (live test of the V3 path) ---
  for (const fee of [500, 3000, 10000] as const) {
    const pool = await client.readContract({ address: V3_FACTORY, abi: v3f, functionName: 'getPool', args: [WHYPE, USDT0, fee] })
    if (pool === zeroAddress) {
      console.log(`V3 pool fee=${fee}: none`)
      continue
    }
    const [s, t0, poolFee] = await Promise.all([
      client.readContract({ address: pool as Address, abi: v3p, functionName: 'slot0' }),
      client.readContract({ address: pool as Address, abi: v3p, functionName: 'token0' }),
      client.readContract({ address: pool as Address, abi: v3p, functionName: 'fee' }),
    ])
    const v3Price = sqrtPriceX96ToPriceX96(s[0])
    console.log(`V3 pool ${pool} fee=${poolFee} token0=${t0}  sqrtPriceX96=${s[0]}  priceX96(t1/t0)=${fmtQ96(v3Price)}`)
    if (v2Price > 0n && v3Price > 0n) {
      const hi = v2Price > v3Price ? v2Price : v3Price
      const lo = v2Price > v3Price ? v3Price : v2Price
      const gapBps = Number(((hi - lo) * 10_000n) / lo)
      console.log(`   ↔ V2/V3 gap = ${gapBps} bps (same-pair cross-kind sanity; big gap ⇒ arb signal)`)
    }
  }
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
