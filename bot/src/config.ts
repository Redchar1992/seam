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
  morpho: Address // 0-fee flash-loan source
  executor: Address // deployed ArbExecutor
  dexes: DexConfig[]
  baseTokens: Address[] // preferred numeraires to borrow/settle (e.g. USDC, WHYPE)
}

const TODO = '0x0000000000000000000000000000000000000000' as Address

export const HYPEREVM: ChainConfig = {
  name: 'hyperevm',
  chainId: 999, // TODO confirm
  rpcUrl: process.env.HYPEREVM_RPC_URL ?? '',
  wsUrl: process.env.HYPEREVM_WS_URL,
  morpho: TODO, // TODO: Morpho deployment on HyperEVM
  executor: (process.env.EXECUTOR_ADDRESS as Address) ?? TODO,
  dexes: [
    // TODO: enumerate HyperEVM AMM DEXs + routers + fee tiers (docs/00 checklist)
  ],
  baseTokens: [
    // TODO: USDC / USDT0 / WHYPE addresses on HyperEVM
  ],
}

export const CHAINS: Record<string, ChainConfig> = { hyperevm: HYPEREVM }

export function loadChain(name: string): ChainConfig {
  const c = CHAINS[name]
  if (!c) throw new Error(`unknown chain: ${name}`)
  return c
}
