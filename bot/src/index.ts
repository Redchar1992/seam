import { createPublicClient, http } from 'viem'
import type { Address } from 'viem'

import { loadChain } from './config'
import { detectTwoHop } from './detect'
import { PoolGraph } from './graph'
import { buildTwoHopRoute } from './routes'
import { simulateRoute } from './simulate'

/**
 * Paper-mode loop (M1): watch → detect → simulate → LOG the Plan it *would* submit.
 * No live transactions. Run for days; measure detection rate and sim-vs-reality error
 * before any live key touches this. Live submission is a separate, flag-gated path (M2).
 */
const PAPER = process.env.LIVE !== '1' // default paper; live is opt-in and separate
const ZERO = '0x0000000000000000000000000000000000000000' as Address

async function main(): Promise<void> {
  const chain = loadChain(process.env.CHAIN ?? 'hyperevm')
  if (!chain.rpcUrl) throw new Error('set <CHAIN>_RPC_URL (dedicated node — public RPC loses)')

  const client = createPublicClient({ transport: http(chain.rpcUrl) })
  const graph = new PoolGraph()

  // TODO(M1): graph.loadFromFactory(...) for each chain.dexes; seed reserves.
  const unwatch = graph.watchReserves(client)

  const gasPrice = await client.getGasPrice().catch(() => 0n)

  // Aave/HyperLend charges a premium; Morpho/Balancer are 0-fee. TODO: derive from the provider.
  const flashPremiumBps = chain.aavePool && chain.aavePool !== ZERO ? 5n : 0n

  const tick = async (): Promise<void> => {
    const pools = graph.all()
    const byAddr = new Map<Address, (typeof pools)[number]>(pools.map((p) => [p.address, p]))
    const candidates = detectTwoHop(pools, chain.baseTokens)

    for (const c of candidates.slice(0, 5)) {
      const route = buildTwoHopRoute(c, byAddr)
      if (!route) continue

      // Real gate: walk the route (v2 off reserves, v3 via QuoterV2), net of premium + gas.
      const sim = await simulateRoute(client, route, {
        flashPremiumBps,
        gasEstimate: 400_000n, // TODO(M2): calibrate from a real run
        gasPriceWei: gasPrice,
        minNetProfit: 0n,
      })
      const tag = PAPER ? 'PAPER' : 'LIVE'
      console.log(
        `[${tag}] ${c.pair} gross=${c.grossProfit} net=${sim.netProfit} ok=${sim.ok}` +
          (sim.revertReason ? ` (${sim.revertReason})` : ''),
      )
      if (sim.ok && !PAPER) {
        // TODO(M2): build Plan (router calldata) → sign → submit (relay if any, else public + gas bid).
        console.log('[LIVE] would submit — build+submit path not wired yet (M2)')
      }
    }
  }

  console.log(`seam ${PAPER ? 'PAPER' : 'LIVE'} on ${chain.name}; pools=${graph.all().length}`)
  // Poll cadence is a placeholder; event-driven trigger off Sync is the M1 target.
  for (;;) {
    await tick()
    await new Promise((r) => setTimeout(r, 3_000))
  }

  void unwatch
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
