import { createPublicClient, http, parseAbi } from 'viem'
import type { Address } from 'viem'

import { loadChain } from './config'
import { detectCrossKind, detectTwoHop } from './detect'
import { PoolGraph } from './graph'
import { basePairs, seedPools } from './load'
import { buildTwoHopRoute } from './routes'
import { simulateRoute } from './simulate'

/**
 * Paper-mode loop (M1): seed pools from live factories → refresh state → detect → LOG what it
 * *would* submit. No live transactions. Run for a while; validate detection + sim-vs-reality
 * before any live key touches this. Live submission is a separate, flag-gated path (M2).
 */
const PAPER = process.env.LIVE !== '1'
const ZERO = '0x0000000000000000000000000000000000000000' as Address
const MAX_TICKS = process.env.MAX_TICKS ? Number(process.env.MAX_TICKS) : Infinity
const MIN_GAP_BPS = process.env.MIN_GAP_BPS ? Number(process.env.MIN_GAP_BPS) : 1

async function main(): Promise<void> {
  const chain = loadChain(process.env.CHAIN ?? 'hyperevm')
  if (!chain.rpcUrl) throw new Error('set <CHAIN>_RPC_URL (dedicated node — public RPC loses)')

  const client = createPublicClient({ transport: http(chain.rpcUrl) })
  const graph = new PoolGraph()

  // loadFromFactory: seed the graph from live V2/V3 factories for base × token pairs.
  const pairs = basePairs(chain.baseTokens, chain.tokens)
  const n = await seedPools(client, chain, pairs, graph)
  console.log(`seam ${PAPER ? 'PAPER' : 'LIVE'} on ${chain.name}: seeded ${n} pools across ${pairs.length} pair(s)`)
  for (const p of graph.all()) {
    console.log(`  ${p.dex.padEnd(14)} ${p.kind} ${p.address}${p.v3Fee ? ` fee=${p.v3Fee}` : ''}`)
  }
  if (graph.all().length === 0) throw new Error('no pools seeded — check config addresses')

  const flashPremiumBps = chain.aavePool && chain.aavePool !== ZERO ? 5n : 0n

  // decimals for the numeraires, so probe sizes are sane per token (~$100 stable / 1 unit else)
  const dec = new Map<string, number>()
  for (const t of chain.baseTokens) {
    const d = await client
      .readContract({ address: t, abi: parseAbi(['function decimals() view returns (uint8)']), functionName: 'decimals' })
      .catch(() => 18)
    dec.set(t.toLowerCase(), Number(d))
  }
  const probeFor = (loanToken: Address): bigint => {
    const d = dec.get(loanToken.toLowerCase()) ?? 18
    return d <= 6 ? 100n * 10n ** BigInt(d) : 10n ** BigInt(d) // $100 for 6-dec stables, 1 unit else
  }

  const tick = async (): Promise<void> => {
    await graph.refresh(client)
    const pools = graph.all()
    const byAddr = new Map<Address, (typeof pools)[number]>(pools.map((p) => [p.address, p]))

    // exact V2↔V2 sizing
    for (const c of detectTwoHop(pools, chain.baseTokens).slice(0, 5)) {
      const route = buildTwoHopRoute(c, byAddr)
      if (!route) continue
      const sim = await simulateRoute(client, route, {
        flashPremiumBps,
        gasCostInLoanToken: 0n, // TODO: convert native gas → loanToken and subtract
        minNetProfit: 0n,
      })
      console.log(`[${tag()}] v2x2 ${c.pair} gross=${c.grossProfit} net=${sim.netProfit} ok=${sim.ok}${reason(sim.revertReason)}`)
      if (sim.ok && !PAPER) console.log('[LIVE] would submit — build+submit path is M2')
    }

    // cross-kind gaps (V2↔V3): probe both directions through the REAL quoter, net of fees+gas
    const gaps = detectCrossKind(pools, chain.baseTokens, MIN_GAP_BPS)
    for (const g of gaps.slice(0, 8)) {
      const amountIn = probeFor(g.loanToken)
      let best = { net: -(2n ** 255n), dir: '' }
      for (const [buy, sell, label] of [
        [g.poolLow, g.poolHigh, 'lo→hi'],
        [g.poolHigh, g.poolLow, 'hi→lo'],
      ] as const) {
        const route = buildTwoHopRoute(
          { pair: g.pair, buyPool: buy, sellPool: sell, loanToken: g.loanToken, amountIn, grossProfit: 0n },
          byAddr,
        )
        if (!route) continue
        const sim = await simulateRoute(client, route, { flashPremiumBps, gasCostInLoanToken: 0n, minNetProfit: 0n })
        if (sim.netProfit > best.net) best = { net: sim.netProfit, dir: label }
      }
      console.log(`[${tag()}] gap ${g.pair} ${g.gapBps}bps probe=${amountIn} best=${best.dir} net=${best.net}${best.net > 0n ? ' 🟢' : ''}`)
    }
    if (detectTwoHop(pools, chain.baseTokens).length === 0 && gaps.length === 0) {
      console.log(`[${tag()}] no candidates this tick`)
    }
  }

  for (let i = 0; i < MAX_TICKS; i++) {
    await tick()
    if (i + 1 < MAX_TICKS) await new Promise((r) => setTimeout(r, 3_000))
  }
}

const tag = (): string => (PAPER ? 'PAPER' : 'LIVE')
const short = (a: Address): string => `${a.slice(0, 8)}…`
const reason = (r?: string): string => (r ? ` (${r})` : '')

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
