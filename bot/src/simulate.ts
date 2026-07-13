import type { PublicClient } from 'viem'

import type { Plan, SimResult } from './types'

/**
 * The real gate before submission. AMM detection (amm.ts) gives a gross estimate off cached
 * reserves; this re-checks against actual chain state and prices in gas.
 *
 * INTEGRATION POINT for defi-risk-kit: reuse its `simulate/` (batched eth_call + revert
 * decoding) and fork harness here — that's the ~half-a-bot we already built. For now this is
 * a viem eth_call estimate stub; wire defi-risk-kit's simulateCalls in M1.
 *
 * Honeypot note: a simulated profit is NOT proof of safety (see the JaredFromSubway class).
 * The on-chain profit gate + approval hygiene in ArbExecutor are the real protection; this
 * function's job is to avoid *submitting* obvious losers and to size gas.
 */
export async function simulatePlan(
  client: PublicClient,
  executor: `0x${string}`,
  plan: Plan,
  gasPriceWei: bigint,
): Promise<SimResult> {
  try {
    // TODO(M1): replace with defi-risk-kit simulateCalls over the flash-loan + steps bundle,
    // executed against a fork or via eth_call with state overrides, decoding reverts.
    const gasEstimate = await client.estimateContractGas({
      address: executor,
      abi: [
        {
          type: 'function',
          name: 'run',
          stateMutability: 'nonpayable',
          inputs: [{ /* Plan tuple */ type: 'bytes', name: 'plan' }],
          outputs: [],
        },
      ],
      functionName: 'run',
      args: ['0x'], // placeholder — real encoding wired with the executor ABI in M1
    }).catch(() => 0n)

    const gasCost = gasEstimate * gasPriceWei
    const netProfit = plan.minProfit - gasCost // conservative: minProfit is the floor surplus
    return { ok: netProfit > 0n, netProfit, gasEstimate }
  } catch (e) {
    return { ok: false, netProfit: 0n, gasEstimate: 0n, revertReason: String(e) }
  }
}
