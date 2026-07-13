import type { Address, PublicClient } from 'viem'
import { parseAbi, parseAbiItem } from 'viem'

import type { Pool } from './types'

const SYNC = parseAbiItem('event Sync(uint112 reserve0, uint112 reserve1)')
const v2pAbi = parseAbi(['function getReserves() view returns (uint112,uint112,uint32)'])
const v3pAbi = parseAbi([
  'function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function liquidity() view returns (uint128)',
])

/**
 * Live pool graph: holds univ2-style pools and keeps reserves fresh from Sync events.
 * Skeleton — loading the initial pool set (via factory PoolCreated logs or a config seed)
 * and the concentrated-liquidity path are TODO for M1.
 */
export class PoolGraph {
  readonly pools = new Map<Address, Pool>()

  add(pool: Pool): void {
    this.pools.set(pool.address, pool)
  }

  all(): Pool[] {
    return [...this.pools.values()]
  }

  /** Subscribe to Sync events for the tracked univ2 pools; update reserves in place.
   *  Returns an unwatch fn. Uses the client's transport (ws preferred for latency). */
  watchReserves(client: PublicClient): () => void {
    const addresses = this.all()
      .filter((p) => p.kind === 'univ2')
      .map((p) => p.address)
    if (addresses.length === 0) return () => {}

    return client.watchEvent({
      address: addresses,
      event: SYNC,
      onLogs: (logs) => {
        for (const log of logs) {
          const p = this.pools.get(log.address as Address)
          if (!p || !log.args) continue
          p.reserve0 = log.args.reserve0 as bigint
          p.reserve1 = log.args.reserve1 as bigint
          p.updatedBlock = log.blockNumber ?? p.updatedBlock
        }
      },
    })
  }

  /** Poll-refresh live state for all pools (v2 reserves, v3 sqrtPriceX96). Simpler than event
   *  subscription for the MVP; swap to watchReserves + v3 Swap events for lower latency later. */
  async refresh(client: PublicClient): Promise<void> {
    await Promise.all(
      this.all().map(async (p) => {
        try {
          if (p.kind === 'univ2') {
            const r = await client.readContract({ address: p.address, abi: v2pAbi, functionName: 'getReserves' })
            p.reserve0 = r[0]
            p.reserve1 = r[1]
          } else if (p.kind === 'univ3') {
            const [s, liq] = await Promise.all([
              client.readContract({ address: p.address, abi: v3pAbi, functionName: 'slot0' }),
              client.readContract({ address: p.address, abi: v3pAbi, functionName: 'liquidity' }),
            ])
            p.sqrtPriceX96 = s[0]
            p.liquidity = liq
          }
        } catch {
          // leave stale on a transient read failure
        }
      }),
    )
  }

  // TODO: watch factory for new pools (long-tail: new pools = where edges AND honeypots live).
}
