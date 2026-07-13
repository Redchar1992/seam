# Chain selection — where to run

> Principle: **build the engine chain-agnostic (EVM), pick the deployment target by config.**
> defi-risk-kit already works this way (per-chain deployments). So "which chain" is not a
> lock-in — it's where you point the bot first. Start where competition is thinnest and your
> existing knowledge transfers.

## The two greenfield EVM candidates

| | **HyperEVM** (Hyperliquid) | **Monad** |
| --- | --- | --- |
| Live since | Feb 2025 | Nov 2025 (newest) |
| EVM | Yes (Cancun+) | Yes (Cancun+), **parallel execution** |
| Block/gas | fast, cheap | 1s, 10k TPS, sub-cent |
| DEX density | thinner — perp/lending-centric (HyperLend $444M, Morpho, LSTs, USDT0) | **rich** — Kuru (AMM+orderbook), Monorail aggregator (15k+ tokens), Perpl, 300+ projects |
| Flash-loan source | Morpho (0-fee) / HyperLend (Aave-style) | Morpho / Aave-forks (verify deployment) |
| MEV infra maturity | **less mature** — no clear Flashbots-equiv relay yet → public mempool | **aPriori** = native MEV-coordination layer → pros already organizing orderflow |
| Your prior knowledge | ✅ studied its EIP-1153 behavior during the Metric audit | none |
| Differentiated edge | **HyperCore orderbook ↔ HyperEVM DEX** price gaps (unique surface) | classic multi-DEX / triangular paths (more pools = more paths) |

## Recommendation

**Primary target = HyperEVM. Build chain-agnostic; deploy there first.** Reasoning:

1. **Competition is thinner** — no mature private-relay/MEV-coordination layer yet, so the pro
   searchers haven't fully moved in. Monad already has aPriori organizing orderflow → the window
   there is closing faster.
2. **A differentiated surface exists**: HyperCore (the native CLOB/perp venue) and HyperEVM (the
   general EVM) are bridged by precompiles. Price gaps between the HyperCore orderbook and
   HyperEVM AMM pools are an arb surface **few EVM-only searchers look at**. ⚠️ **Verify
   atomicity first** — if HyperCore writes from HyperEVM are asynchronous (CoreWriter-style), the
   cross-venue leg is NOT revert-safe and becomes an inventory play. Confirm before relying on it.
3. **0-fee Morpho flash loans** + you already know Morpho cold (defi-risk-kit).
4. **Knowledge reuse** — you profiled HyperEVM's transient-storage semantics for the audit; the
   executor's EIP-1153 guard depends on exactly that.

**Keep Monad as target 2.** It has more AMM DEXs → more classic DEX-DEX/triangular paths, which
is the safer, better-understood MVP strategy. Because the engine is chain-agnostic, pointing it at
Monad later is a config + a router allowlist, not a rewrite. If the HyperCore surface turns out
non-atomic, Monad's raw DEX density may actually be the better first money-maker.

## First-week validation checklist (before committing)

- [ ] Confirm a 0-fee (or low-fee) flash-loan provider is live on the target chain (Morpho?).
- [ ] Enumerate the AMM DEXs + their routers (allowlist candidates) and where liquidity actually is.
- [ ] Is there private orderflow / a bundle relay? If NOT → losing races cost gas (public mempool).
      Quantify: how bad is the gas-bleed at target gas prices?
- [ ] HyperEVM only: is the HyperCore↔HyperEVM precompile path atomic (revert-safe) or async?
- [ ] Reorg depth / finality — how long until a landed arb is safe?
- [ ] RPC quality: public vs a paid node. (Same logic on a dedicated RPC captures ~8× more.)
