import { createPublicClient, http } from 'viem'

import { loadChain } from './config'
import { detectTwoHop } from './detect'
import { PoolGraph } from './graph'
import { simulatePlan } from './simulate'

/**
 * Paper-mode loop (M1): watch → detect → simulate → LOG the Plan it *would* submit.
 * No live transactions. Run for days; measure detection rate and sim-vs-reality error
 * before any live key touches this. Live submission is a separate, flag-gated path (M2).
 */
const PAPER = process.env.LIVE !== '1' // default paper; live is opt-in and separate

async function main(): Promise<void> {
  const chain = loadChain(process.env.CHAIN ?? 'hyperevm')
  if (!chain.rpcUrl) throw new Error('set <CHAIN>_RPC_URL (dedicated node — public RPC loses)')

  const client = createPublicClient({ transport: http(chain.rpcUrl) })
  const graph = new PoolGraph()

  // TODO(M1): graph.loadFromFactory(...) for each chain.dexes; seed reserves.
  const unwatch = graph.watchReserves(client)

  const gasPrice = await client.getGasPrice().catch(() => 0n)

  const tick = async (): Promise<void> => {
    const candidates = detectTwoHop(graph.all(), chain.baseTokens)
    for (const c of candidates.slice(0, 5)) {
      // TODO(M1): build the real Plan (flash loan + router calldata) from the candidate.
      const plan = {
        loanToken: c.loanToken,
        loanAmount: c.amountIn,
        minProfit: c.grossProfit / 2n, // haircut; real floor set after simulate
        profitReceiver: chain.executor,
        steps: [],
      }
      const sim = await simulatePlan(client, chain.executor, plan, gasPrice)
      const tag = PAPER ? 'PAPER' : 'LIVE'
      console.log(
        `[${tag}] ${c.pair} gross=${c.grossProfit} net=${sim.netProfit} ok=${sim.ok} in=${c.amountIn}`,
      )
      if (sim.ok && !PAPER) {
        // TODO(M2): sign + submit (private relay if available, else public mempool + gas bid).
        console.log('[LIVE] would submit — submission path not wired yet (M2)')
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
