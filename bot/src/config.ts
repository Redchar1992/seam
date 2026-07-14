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
  feeBps: bigint // univ2 fee; univ3 uses per-pool tiers (see v3Fees)
  quoter?: Address // univ3 QuoterV2 (exact-input sizing)
  v3Fees?: number[] // univ3 fee tiers present (uint24: 500/3000/10000)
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
  baseTokens: Address[] // numeraires to borrow/settle (deepest stables + WHYPE)
  tokens: Address[] // liquid tokens to watch; pairs = baseTokens × tokens
}

const TODO = '0x0000000000000000000000000000000000000000' as Address

/**
 * HyperEVM. Addresses below are **VERIFIED on-chain 2026-07-13** (getCode + probe calls; see
 * scripts/verify-hyperevm.ts + verify2-hyperevm.ts). Notably the official HyperSwap docs listed
 * a V2 factory/router that had NO CODE — the real live pair came from the router's factory().
 * That is exactly why every address is verified, never trusted from docs.
 *
 * Flash-loan source = **HyperLend** (Aave-v3-style Pool, cross-validated via ADDRESSES_PROVIDER).
 * The executor uses Aave's `executeOperation` (owed = amount + premium). One gap remains:
 * HyperSwap V3 **QuoterV2** (not yet located) — the V3 price-read path is validated live via
 * slot0, but exact-input sizing needs the quoter (fill it before relying on V3 simulate).
 */
export const HYPEREVM: ChainConfig = {
  name: 'hyperevm',
  chainId: 999, // VERIFIED (eth_chainId → 0x3e7)
  rpcUrl: process.env.HYPEREVM_RPC_URL ?? 'https://rpc.hyperliquid.xyz/evm', // public fallback; use a dedicated node live
  wsUrl: process.env.HYPEREVM_WS_URL,
  morpho: TODO, // unused on HyperEVM (no confirmed 0-fee source)
  aavePool: '0x00A89d7a5A02160f20150EbEA7a2b5E4879A1A8b', // HyperLend Pool — VERIFIED (Aave-style; premium)
  executor: (process.env.EXECUTOR_ADDRESS as Address) ?? TODO,
  dexes: [
    {
      id: 'hyperswap-v2',
      kind: 'univ2',
      factory: '0x724412C00059bf7d6ee7d4a1d0D5cd4de3ea1C48', // VERIFIED (3125 pairs)
      router: '0xb4a9C4e6Ea8E2191d2FA5B380452a634Fb21240A', // VERIFIED (factory() matches)
      feeBps: 30n, // ⚠️ assumed 0.30% — confirm HyperSwap V2's actual fee
    },
    {
      id: 'hyperswap-v3',
      kind: 'univ3',
      factory: '0xB1c0fa0B789320044A6F623cFe5eBda9562602E3', // VERIFIED (getPool returns real pools)
      router: '0x4E2960a8cd19B467b82d26D83fAcb0fAE26b094D', // VERIFIED (SwapRouter, factory() matches)
      feeBps: 0n, // per-pool tiers below
      quoter: '0x03A918028f22D9E1473B7959C927AD7425A45C7C', // QuoterV2 — VERIFIED (factory() matches; live quote works)
      v3Fees: [500, 3000, 10000], // VERIFIED: WHYPE/USDT0 pools exist at all three tiers
    },
    {
      id: 'hybra-v3',
      kind: 'univ3',
      factory: '0x2dC0Ec0F0db8bAF250eCccF268D7dFbF59346E5E', // VERIFIED (Uni-V3 compatible; real pools)
      router: '0x7DB3D09fF3B398A771d0e2cdE8ac612941C9E801', // VERIFIED (has code)
      feeBps: 0n,
      quoter: '0x9AAa88ddd409C015F3ab3F557D3B138ec3cd66C0', // VERIFIED (factory() matches; live quote works)
      v3Fees: [100, 500, 3000, 10000], // WHYPE/USDT0 liquid at 500; empty tiers filtered by liquidity
    },
    // Second DEX = real cross-DEX arb. Live check: WHYPE/USDT0 1-unit quote HyperSwap $63.02 vs Hybra $62.92.
    // KittenSwap (Algebra) needs a dedicated adapter (getPool without fee tier) — TODO if pursuing.
  ],
  // Numeraires (borrow/settle). All VERIFIED on-chain (symbol+decimals) via discover-tokens.ts.
  baseTokens: [
    '0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb', // USDT0 (6)
    '0xb88339CB7199b77E23DB6E890353E22632Ba630f', // USDC (6, Circle)
    '0x5555555555555555555555555555555555555555', // WHYPE (18)
  ],
  // Liquid tokens to watch (pairs = baseTokens × tokens). VERIFIED as hub tokens on HyperSwap V2.
  tokens: [
    '0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb', // USDT0 (6)
    '0xb88339CB7199b77E23DB6E890353E22632Ba630f', // USDC (6)
    '0x5555555555555555555555555555555555555555', // WHYPE (18)
    '0x02c6a2fA58cC01A18B8D9E00eA48d65E4dF26c70', // feUSD (18, Felix)
    '0xca79db4B49f608eF54a5CB813FbEd3a6387bC645', // USDXL (18)
    '0xfD739d4e423301CE9385c1fb8850539D657C296D', // kHYPE (18, Kinetiq LST)
    '0x9b498C3c8A0b8CD8BA1D9851d40D186F1872b44E', // PURR (18)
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
  morpho: TODO, // flash source TBD for live (Balancer/Morpho on Monad — verify); paper uses 0-fee
  aavePool: TODO,
  executor: (process.env.MONAD_EXECUTOR_ADDRESS as Address) ?? TODO,
  // All VERIFIED on-chain 2026-07-14 (scripts/verify-monad.ts): getCode + factory() cross-checks.
  dexes: [
    {
      id: 'uni-v2',
      kind: 'univ2',
      factory: '0x182a927119D56008d921126764bF884221b10f59', // VERIFIED (21,246 pairs; router.factory() matches)
      router: '0x4B2ab38DBF28D31D467aA8993f6c2585981D6804', // VERIFIED
      feeBps: 30n,
    },
    {
      id: 'uni-v3',
      kind: 'univ3',
      factory: '0x204FAca1764B154221e35c0d20aBb3c525710498', // VERIFIED (canonical Uniswap V3)
      router: '0xfE31F71C1b106EAc32F1A19239c9a9A72ddfb900', // VERIFIED (SwapRouter02)
      feeBps: 0n,
      quoter: '0x661E93cca42AfacB172121EF892830cA3b70F08d', // VERIFIED (QuoterV2; factory() matches; live quote works)
      v3Fees: [500, 3000, 10000],
    },
  ],
  // Only real hubs. Monad's V2 is ~all junk/meme tokens (honeypot-dense) — WMON/USDC is the liquid pair.
  baseTokens: [
    '0x754704Bc059F8C67012fEd69BC8A327a5aafb603', // USDC (6) — VERIFIED
    '0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A', // WMON (18) — VERIFIED (from router.WETH())
  ],
  tokens: [
    '0x754704Bc059F8C67012fEd69BC8A327a5aafb603', // USDC (6)
    '0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A', // WMON (18)
  ],
}

export const CHAINS: Record<string, ChainConfig> = { hyperevm: HYPEREVM, monad: MONAD }

export function loadChain(name: string): ChainConfig {
  const c = CHAINS[name]
  if (!c) throw new Error(`unknown chain: ${name}`)
  return c
}
