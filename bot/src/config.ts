import type { Address } from 'viem'

/**
 * Chain + venue config. The engine is chain-agnostic; this is the only place that
 * changes when pointing at a different chain (HyperEVM first, Monad second).
 *
 * ⚠️ Addresses are TODO — fill from the docs/00 week-1 validation on the target chain.
 * Nothing here is confirmed; do not go live until each is verified on-chain.
 */
export interface DexConfig {
  id: string
  kind: 'univ2' | 'univ3' | 'orderbook'
  factory: Address
  router: Address // must be setAllowedTarget(true) on the executor
  feeBps: bigint
}

export interface ChainConfig {
  name: string
  chainId: number
  rpcUrl: string // paid/dedicated node — public RPC captures ~8x fewer fills
  wsUrl?: string
  // Flash-loan providers — mirrors ArbExecutor(morpho, aavePool). Zero-address = unused.
  morpho: Address // 0-fee provider (Morpho Blue iface); Provider.Morpho
  aavePool: Address // Aave-v3-style provider (HyperLend); Provider.Aave (owed = amount + premium)
  executor: Address // deployed ArbExecutor
  dexes: DexConfig[]
  baseTokens: Address[] // preferred numeraires to borrow/settle (e.g. USDC, WHYPE)
}

const TODO = '0x0000000000000000000000000000000000000000' as Address

/**
 * HyperEVM. VERIFIED on-chain 2026-07-13: chainId 999 (0x3e7), public RPC live.
 * Addresses below marked TODO must be pulled from each protocol's docs / the explorer and
 * confirmed to have code before going live — NEVER trust an un-verified hex here (fund loss).
 *
 * Flash-loan source = **HyperLend** (Aave-v3-style), NOT Morpho. ⚠️ This means the on-chain
 * executor's callback must be Aave's `executeOperation` (owed = assets + premium), not Morpho's
 * `onMorphoFlashLoan` (owed = assets). See docs/00 §flash-loan and contracts TODO.
 *
 * DEX reality: HyperSwap (Uniswap V2 + V3 fork) and KittenSwap (Velodrome-style: volatile
 * x*y=k + stable). amm.ts/detect.ts cover **univ2 + KittenSwap-volatile** only; the bulk of
 * liquidity is HyperSwap **V3** (concentrated) → those pools need a CL quoter via `simulate`.
 */
export const HYPEREVM: ChainConfig = {
  name: 'hyperevm',
  chainId: 999, // VERIFIED (eth_chainId → 0x3e7)
  rpcUrl: process.env.HYPEREVM_RPC_URL ?? 'https://rpc.hyperliquid.xyz/evm', // public fallback; use a dedicated node live
  wsUrl: process.env.HYPEREVM_WS_URL,
  morpho: TODO, // unused on HyperEVM (no confirmed 0-fee source)
  aavePool: TODO, // HyperLend Pool (Aave-v3-style) — fill from hyperlend docs; owed = amount + premium
  executor: (process.env.EXECUTOR_ADDRESS as Address) ?? TODO,
  dexes: [
    // { id: 'hyperswap-v2', kind: 'univ2', factory: <addr>, router: <addr>, feeBps: 30n }, // TODO addrs
    // { id: 'kittenswap-vol', kind: 'univ2', factory: <addr>, router: <addr>, feeBps: <fee> }, // Velodrome volatile
    // HyperSwap V3 / KittenSwap stable → kind 'univ3'/other, route via simulate (CL quoter) — not amm.ts
  ],
  baseTokens: [
    // TODO: USDC / USDT0 / WHYPE addresses (verify on explorer)
  ],
}

/**
 * Monad. VERIFIED on-chain 2026-07-13: chainId 143 (0x8f), public RPC live. Mainnet Nov 2025.
 * Single-slot finality, no reorgs. Richer DEX density than HyperEVM: **canonical Uniswap V3**
 * (addresses from developers.uniswap.org), PancakeSwap (V2+V3), Balancer, Kuru (CLOB+CL), Pinot,
 * Monorail aggregator. amm.ts covers PancakeSwap-V2/other univ2; V3/CLOB via simulate.
 *
 * Flash loan: verify — **Balancer (0-fee)** if deployed is ideal, else Uniswap-V3 `flash()` /
 * an Aave fork. (0-fee beats HyperEVM's HyperLend Aave premium for thin-margin arb.)
 *
 * ⚠️ Harder operationally: parallel execution (OCC) + deferred execution + 1s blocks mean
 * inclusion is NOT a simple gasPrice PGA — builders can't fully simulate, tips are reputation-
 * gated, and pool contention causes re-execution. aPriori is organizing signed/screened
 * orderflow (pros arriving). Target-2 for that reason; see docs/00.
 */
export const MONAD: ChainConfig = {
  name: 'monad',
  chainId: 143, // VERIFIED (eth_chainId → 0x8f)
  rpcUrl: process.env.MONAD_RPC_URL ?? 'https://rpc.monad.xyz', // public fallback; dedicated node live
  wsUrl: process.env.MONAD_WS_URL,
  morpho: TODO, // prefer a 0-fee source here (Balancer/Morpho if deployed)
  aavePool: TODO, // Aave-fork fallback if no 0-fee source
  executor: (process.env.MONAD_EXECUTOR_ADDRESS as Address) ?? TODO,
  dexes: [
    // { id: 'pancake-v2', kind: 'univ2', factory: <addr>, router: <addr>, feeBps: 25n }, // TODO
    // Uniswap V3 (canonical, addrs from developers.uniswap.org), Kuru CLOB+CL → simulate path
  ],
  baseTokens: [
    // TODO: USDC / USDT / WMON addresses (verify on explorer)
  ],
}

export const CHAINS: Record<string, ChainConfig> = { hyperevm: HYPEREVM, monad: MONAD }

export function loadChain(name: string): ChainConfig {
  const c = CHAINS[name]
  if (!c) throw new Error(`unknown chain: ${name}`)
  return c
}
