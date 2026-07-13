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

---

## HyperEVM validation — findings (2026-07-13)

Verified on-chain + from docs. **Two findings change the plan** (marked 🔴).

| Item | Finding | Impact |
| --- | --- | --- |
| Chain | chainId **999** (verified eth_chainId=0x3e7), public RPC `rpc.hyperliquid.xyz/evm` live | ✅ config grounded |
| Finality | **instant, NO reorgs** — finalized blocks can't revert | ✅ **removes reorg risk** from the threat model |
| Flash loan | **HyperLend** (Aave-v3-style), supports flash loans. Morpho NOT confirmed here | 🔴 executor must use Aave `executeOperation` (owed = assets + **premium**), not Morpho's callback |
| DEXs | HyperSwap (Uni V2+V3 fork, ~$57M), KittenSwap (Velodrome: volatile x*y=k + stable, ~$32M) | ✅ constant-product surface exists |
| Liquidity | **concentrated in HyperSwap V3** (CL), not V2 | 🔴 amm.ts covers only the minority; real volume needs a **V3/CL quoter via simulate** |
| **HyperCore arb** | reads via precompiles are atomic; **writes via CoreWriter (0x3333) are async, delayed a few s, no revert propagation** | 🔴 **the orderbook↔DEX edge is NOT revert-safe — DROP it from the atomic strategy** |
| Mempool | public, **gasPrice-ordered PGA**; dual-block (1s/3M + 1min/30M); no standard private relay | ⚠️ **gas-bleed on losing races is real + frontrunning possible** (no relay to hide in) |
| Competition | active MEV bot(s) already (e.g. 0xe2c…8888) but early | ⚠️ contested but not saturated |

### Updated recommendation

The **HyperCore differentiated edge I hoped for is off the table** (CoreWriter is deliberately
async to kill latency games). So HyperEVM is not "special" — it's **classic DEX-DEX atomic arb on
a fast, public-mempool, gas-PGA chain**. It's still a reasonable *first* target because:

- **instant finality** (no reorg risk — a genuine plus over most chains),
- you already know it, and it's now **concrete/verified** (chainId, RPC, HyperLend flash loans),
- HyperLend flash loans are live.

But be clear-eyed: **(a)** swap the executor to HyperLend's Aave-style callback (`owed = assets +
premium` — the profit gate must clear the premium too); **(b)** to reach real liquidity you must
quote **HyperSwap V3** (CL), so the `simulate` path is not optional, not a nice-to-have; **(c)**
public mempool + gas PGA means you compete on gasPrice and **pay gas on losing/ frontrun races** —
size `minProfit` well above worst-case gas, and expect frontrunning.

**Monad stays a live alternative, not a fallback.** With HyperEVM's special edge gone, the choice
is now mostly "instant finality + prior knowledge (HyperEVM)" vs "higher DEX density + sub-cent gas
(Monad)". Run the same validation on Monad before fully committing; the engine is chain-agnostic so
this is cheap.

---

## Monad validation — findings (2026-07-13)

| Item | Finding | Notes |
| --- | --- | --- |
| Chain | chainId **143** (verified eth_chainId=0x8f), RPC `rpc.monad.xyz` live; mainnet Nov 2025 | ✅ config grounded |
| Finality | **single-slot final, no reorgs** (deferred execution: order then execute) | ✅ no reorg risk (same as HyperEVM) |
| DEXs | **richer**: canonical **Uniswap V3**, PancakeSwap (V2+V3), Balancer, Kuru (CLOB+CL), Pinot, Monorail agg; 293+ dApps | ✅ more pools = more paths; PancakeSwap V2 = univ2 surface |
| Liquidity | concentrated in V3/CL (as everywhere) | 🔴 CL quoting via simulate still mandatory |
| Flash loan | **Balancer (0-fee)** if deployed, else Uni-V3 `flash()` / Aave fork — verify | ✅ potentially **0-fee** (beats HyperLend's Aave premium) |
| MEV infra | **aPriori** building signed/screened orderflow (Uni-v4-hook-like), off the open mempool | ⚠️ pros organizing faster than on HyperEVM |
| Inclusion | **parallel exec (OCC) + deferred exec + 1s blocks** → NOT a simple gasPrice PGA; builders can't fully simulate, tips reputation-gated, pool contention re-executes | 🔴 **harder for a solo to game inclusion** than HyperEVM's serial PGA |
| Prior knowledge | none | — |

## FINAL DECISION — HyperEVM first, Monad second

Both chains: no reorgs, liquidity in V3 (CL quoting mandatory either way). The deciding axis is
**inclusion model + competition maturity + familiarity**, not DEX count.

**Build and validate on HyperEVM first**, because:

1. **Simpler, well-understood inclusion** — a serial **gasPrice PGA** is the classic searcher game
   you can actually learn and reason about. Monad's parallel/deferred execution with
   reputation-gated, un-simulatable inclusion is a research problem stacked on top of the arb
   problem — the wrong place to learn the machine.
2. **Less-organized competition** — no aPriori-equivalent orderflow-capture layer on HyperEVM yet;
   Monad's pros are already organizing.
3. **Familiarity** — you profiled HyperEVM for the audit.
4. **Cheap to be wrong** — the engine is chain-agnostic (both configs ready, chainIds verified).
   If the HyperEVM paper phase shows the DEX surface is too thin to find edges, flip `CHAIN=monad`.

**Accept in exchange:** thinner DEXs + HyperLend Aave-**premium** flash loans on HyperEVM. Those
are exactly why **Monad is the strong second** — richer density + likely **0-fee Balancer** flash —
to port to once the machine works and you can stomach the harder inclusion environment.

**Trip-wire to switch early:** if M1 (paper) on HyperEVM logs too few / too-thin opportunities over
several days, that's the signal the surface is inadequate → move to Monad rather than force it.
