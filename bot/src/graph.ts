import type { Address, PublicClient } from 'viem'
import { parseAbiItem } from 'viem'

import type { Pool } from './types'

const SYNC = parseAbiItem('event Sync(uint112 reserve0, uint112 reserve1)')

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

  // TODO(M1): loadFromFactory(factory, fromBlock) — enumerate PoolCreated, seed pools+reserves.
  // TODO(M1): watch factory for new pools (long-tail: new pools = where edges AND honeypots live).
}
