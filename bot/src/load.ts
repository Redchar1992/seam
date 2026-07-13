import { getAddress, parseAbi, zeroAddress } from 'viem'
import type { Address, PublicClient } from 'viem'

import type { ChainConfig } from './config'
import type { PoolGraph } from './graph'

const v2fAbi = parseAbi(['function getPair(address,address) view returns (address)'])
const v2pAbi = parseAbi([
  'function getReserves() view returns (uint112,uint112,uint32)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
])
const v3fAbi = parseAbi(['function getPool(address,address,uint24) view returns (address)'])
const v3pAbi = parseAbi([
  'function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function liquidity() view returns (uint128)',
])

/** All unordered pairs among the given tokens. */
export function pairsOf(tokens: Address[]): [Address, Address][] {
  const out: [Address, Address][] = []
  for (let i = 0; i < tokens.length; i++)
    for (let j = i + 1; j < tokens.length; j++) out.push([tokens[i]!, tokens[j]!])
  return out
}

/** Pairs of (each base numeraire) × (each watched token), deduped. Every pair has a base side. */
export function basePairs(bases: Address[], tokens: Address[]): [Address, Address][] {
  const seen = new Set<string>()
  const out: [Address, Address][] = []
  for (const b of bases) {
    for (const t of tokens) {
      if (b.toLowerCase() === t.toLowerCase()) continue
      const key = [b.toLowerCase(), t.toLowerCase()].sort().join(':')
      if (seen.has(key)) continue
      seen.add(key)
      out.push([b, t])
    }
  }
  return out
}

/**
 * Seed the graph from live factories: for each pair × each configured DEX, resolve the pool
 * (V2 getPair / V3 getPool per fee tier), read its state, and add it. This is the concrete
 * "loadFromFactory" — it makes the paper loop run against real chain state.
 */
export async function seedPools(
  client: PublicClient,
  chain: ChainConfig,
  pairs: [Address, Address][],
  graph: PoolGraph,
): Promise<number> {
  const block = await client.getBlockNumber().catch(() => 0n)
  let added = 0

  for (const [a, b] of pairs) {
    for (const dex of chain.dexes) {
      try {
        if (dex.kind === 'univ2') {
          const addr = await client.readContract({
            address: dex.factory,
            abi: v2fAbi,
            functionName: 'getPair',
            args: [a, b],
          })
          if (addr === zeroAddress) continue
          const pool = getAddress(addr)
          const [res, t0, t1] = await Promise.all([
            client.readContract({ address: pool, abi: v2pAbi, functionName: 'getReserves' }),
            client.readContract({ address: pool, abi: v2pAbi, functionName: 'token0' }),
            client.readContract({ address: pool, abi: v2pAbi, functionName: 'token1' }),
          ])
          graph.add({
            address: pool,
            dex: dex.id,
            kind: 'univ2',
            token0: t0,
            token1: t1,
            reserve0: res[0],
            reserve1: res[1],
            feeBps: dex.feeBps,
            updatedBlock: block,
          })
          added++
        } else if (dex.kind === 'univ3') {
          for (const fee of dex.v3Fees ?? []) {
            const addr = await client.readContract({
              address: dex.factory,
              abi: v3fAbi,
              functionName: 'getPool',
              args: [a, b, fee],
            })
            if (addr === zeroAddress) continue
            const pool = getAddress(addr)
            const [s, t0, t1, liq] = await Promise.all([
              client.readContract({ address: pool, abi: v3pAbi, functionName: 'slot0' }),
              client.readContract({ address: pool, abi: v3pAbi, functionName: 'token0' }),
              client.readContract({ address: pool, abi: v3pAbi, functionName: 'token1' }),
              client.readContract({ address: pool, abi: v3pAbi, functionName: 'liquidity' }),
            ])
            graph.add({
              address: pool,
              dex: dex.id,
              kind: 'univ3',
              token0: t0,
              token1: t1,
              reserve0: 0n,
              reserve1: 0n,
              feeBps: 0n,
              sqrtPriceX96: s[0],
              liquidity: liq,
              v3Fee: fee,
              ...(dex.quoter ? { quoter: dex.quoter } : {}),
              updatedBlock: block,
            })
            added++
          }
        }
      } catch {
        // skip a pool that fails to read; a thin/absent pool shouldn't abort seeding
      }
    }
  }
  return added
}
