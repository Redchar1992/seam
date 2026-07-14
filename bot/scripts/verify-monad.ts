/**
 * Monad: verify Uniswap V2 + V3 on-chain, read WMON, discover hub tokens by enumerating the
 * V2 factory, and live-quote WMON→stable via the V3 QuoterV2. Zero guessing.
 * Run: COREPACK_ENABLE_STRICT=0 MONAD_RPC_URL=... tsx scripts/verify-monad.ts
 */
import { createPublicClient, getAddress, http, parseAbi, zeroAddress } from 'viem'
import type { Address, PublicClient } from 'viem'

import { quoteV3ExactInput } from '../src/v3'

const client: PublicClient = createPublicClient({
  transport: http(process.env.MONAD_RPC_URL ?? 'https://rpc.monad.xyz'),
})
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11' as Address

const V3_FACTORY = getAddress('0x204faca1764b154221e35c0d20abb3c525710498')
const V3_QUOTER = getAddress('0x661e93cca42afacb172121ef892830ca3b70f08d')
const V3_ROUTER = getAddress('0xfe31f71c1b106eac32f1a19239c9a9a72ddfb900')
const V2_FACTORY = getAddress('0x182a927119d56008d921126764bf884221b10f59')
const V2_ROUTER = getAddress('0x4b2ab38dbf28d31d467aa8993f6c2585981d6804')

const facGetter = parseAbi(['function factory() view returns (address)'])
const v2r = parseAbi(['function factory() view returns (address)', 'function WETH() view returns (address)'])
const v2f = parseAbi([
  'function allPairsLength() view returns (uint256)',
  'function allPairs(uint256) view returns (address)',
])
const pairAbi = parseAbi(['function token0() view returns (address)', 'function token1() view returns (address)'])
const erc20 = parseAbi(['function symbol() view returns (string)', 'function decimals() view returns (uint8)'])

async function hasCode(a: Address): Promise<string> {
  const c = await client.getCode({ address: a }).catch(() => undefined)
  return c && c !== '0x' ? '✓' : '✗NOCODE'
}

async function main() {
  console.log(`chainId=${await client.getChainId()} (expect 143)\n`)

  // Uni V3
  for (const [k, a] of [['V3_FACTORY', V3_FACTORY], ['V3_QUOTER', V3_QUOTER], ['V3_ROUTER', V3_ROUTER]] as const)
    console.log(`${await hasCode(a)} ${k} ${a}`)
  const qf = await client.readContract({ address: V3_QUOTER, abi: facGetter, functionName: 'factory' }).catch(() => zeroAddress)
  console.log(`   quoter.factory()=${qf} ${qf.toLowerCase() === V3_FACTORY.toLowerCase() ? '✅' : '❌'}`)

  // Uni V2 + WMON
  console.log(`${await hasCode(V2_FACTORY)} V2_FACTORY ${V2_FACTORY}`)
  console.log(`${await hasCode(V2_ROUTER)} V2_ROUTER ${V2_ROUTER}`)
  const [rf, wmon, len] = await Promise.all([
    client.readContract({ address: V2_ROUTER, abi: v2r, functionName: 'factory' }),
    client.readContract({ address: V2_ROUTER, abi: v2r, functionName: 'WETH' }),
    client.readContract({ address: V2_FACTORY, abi: v2f, functionName: 'allPairsLength' }),
  ])
  console.log(`   router.factory()=${rf} ${rf.toLowerCase() === V2_FACTORY.toLowerCase() ? '✅' : '❌'}  WMON=${wmon}  pairs=${len}`)

  // discover hub tokens from a strided sample of V2 pairs
  const total = Number(len)
  const SAMPLE = 240
  const stride = Math.max(1, Math.floor(total / SAMPLE))
  const idxs = Array.from({ length: Math.min(SAMPLE, total) }, (_, k) => BigInt(k * stride))
  const pairAddrs = await client.multicall({
    multicallAddress: MULTICALL3,
    allowFailure: true,
    contracts: idxs.map((i) => ({ address: V2_FACTORY, abi: v2f, functionName: 'allPairs', args: [i] }) as const),
  })
  const pairs = pairAddrs.filter((r) => r.status === 'success').map((r) => r.result as Address)
  const toks = await client.multicall({
    multicallAddress: MULTICALL3,
    allowFailure: true,
    contracts: pairs.flatMap((p) => [
      { address: p, abi: pairAbi, functionName: 'token0' } as const,
      { address: p, abi: pairAbi, functionName: 'token1' } as const,
    ]),
  })
  const freq = new Map<string, number>()
  for (const r of toks) if (r.status === 'success') { const a = (r.result as Address).toLowerCase(); freq.set(a, (freq.get(a) ?? 0) + 1) }
  const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
  const meta = await client.multicall({
    multicallAddress: MULTICALL3,
    allowFailure: true,
    contracts: top.flatMap(([a]) => [
      { address: getAddress(a), abi: erc20, functionName: 'symbol' } as const,
      { address: getAddress(a), abi: erc20, functionName: 'decimals' } as const,
    ]),
  })
  console.log('\ntop hub tokens (Uni V2 Monad):')
  const syms: Record<string, { addr: Address; sym: unknown; dec: unknown }> = {}
  top.forEach(([addr, count], i) => {
    const sym = meta[i * 2]?.status === 'success' ? meta[i * 2]!.result : '?'
    const dec = meta[i * 2 + 1]?.status === 'success' ? meta[i * 2 + 1]!.result : '?'
    console.log(`  ${String(count).padStart(3)}  ${getAddress(addr)}  ${sym} (${dec})`)
    if (typeof sym === 'string') syms[sym] = { addr: getAddress(addr), sym, dec }
  })

  // live V3 quote: 1 WMON -> first stable-looking token
  const stable = Object.values(syms).find((s) => /usd/i.test(String(s.sym)))
  if (stable) {
    console.log(`\nlive V3 quote 1 WMON -> ${stable.sym}:`)
    for (const fee of [500, 3000, 10000]) {
      const out = await quoteV3ExactInput(client, { quoter: V3_QUOTER, tokenIn: getAddress(wmon), tokenOut: stable.addr, amountIn: 10n ** 18n, fee }).catch((e) => `err ${String(e).slice(0, 40)}`)
      console.log(`  fee=${fee}: ${out}`)
    }
  }
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
