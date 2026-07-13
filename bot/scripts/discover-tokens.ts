/**
 * Discover the most liquid hub tokens on HyperSwap V2 empirically — enumerate a strided sample
 * of the factory's real pairs, tally token frequency, and print the top tokens with symbol/decimals.
 * Zero guessing: every token comes from a real on-chain pair. Feed the top ones (verified) to config.
 * Run: COREPACK_ENABLE_STRICT=0 tsx scripts/discover-tokens.ts
 */
import { createPublicClient, getAddress, http, parseAbi } from 'viem'
import type { Address, PublicClient } from 'viem'

const client: PublicClient = createPublicClient({
  transport: http(process.env.HYPEREVM_RPC_URL ?? 'https://rpc.hyperliquid.xyz/evm'),
})
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11' as Address
const V2_FACTORY = getAddress('0x724412C00059bf7d6ee7d4a1d0D5cd4de3ea1C48')

const facAbi = parseAbi([
  'function allPairsLength() view returns (uint256)',
  'function allPairs(uint256) view returns (address)',
])
const pairAbi = parseAbi([
  'function token0() view returns (address)',
  'function token1() view returns (address)',
])
const erc20 = parseAbi(['function symbol() view returns (string)', 'function decimals() view returns (uint8)'])

const SAMPLE = 240 // strided sample of pairs

async function main() {
  const len = await client.readContract({ address: V2_FACTORY, abi: facAbi, functionName: 'allPairsLength' })
  const total = Number(len)
  const stride = Math.max(1, Math.floor(total / SAMPLE))
  const idxs = Array.from({ length: Math.min(SAMPLE, total) }, (_, k) => BigInt(k * stride))
  console.log(`V2 factory pairs=${total}, sampling ${idxs.length} (stride ${stride})`)

  const pairAddrs = await client.multicall({
    multicallAddress: MULTICALL3,
    allowFailure: true,
    contracts: idxs.map((i) => ({ address: V2_FACTORY, abi: facAbi, functionName: 'allPairs', args: [i] }) as const),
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
  for (const r of toks) {
    if (r.status !== 'success') continue
    const a = (r.result as Address).toLowerCase()
    freq.set(a, (freq.get(a) ?? 0) + 1)
  }
  const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)

  const meta = await client.multicall({
    multicallAddress: MULTICALL3,
    allowFailure: true,
    contracts: top.flatMap(([a]) => [
      { address: getAddress(a), abi: erc20, functionName: 'symbol' } as const,
      { address: getAddress(a), abi: erc20, functionName: 'decimals' } as const,
    ]),
  })

  console.log('\ntop hub tokens (by pair count in sample):')
  top.forEach(([addr, count], i) => {
    const sym = meta[i * 2]?.status === 'success' ? meta[i * 2]!.result : '?'
    const dec = meta[i * 2 + 1]?.status === 'success' ? meta[i * 2 + 1]!.result : '?'
    console.log(`  ${String(count).padStart(3)}  ${getAddress(addr)}  ${sym} (${dec})`)
  })
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
