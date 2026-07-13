# Bot architecture

Off-chain brain (TS/viem) computes routes and enforces economics; on-chain `ArbExecutor`
enforces the safety envelope. The brain can be wrong (bad quote, honeypot) and still never lose
principal — the contract's profit gate reverts the whole tx.

## Pipeline

```
 WATCH ───────────► DETECT ─────────► SIMULATE ────────► BUILD ──────────► SUBMIT ────────► SETTLE
 new pools,         cross-DEX /       fork / eth_call    encode Plan       to relay (if       confirm,
 swaps, reserve     triangular        net PnL after      (loan + steps),   any) else public   record PnL,
 deltas, oracle     price gap         gas+fee+slippage   sign              mempool + gas bid   sweep dust
```

Component → source of truth:

| Stage | What it does | Reuse |
| --- | --- | --- |
| **Watch** | subscribe to new-pool events (factory `PoolCreated`), swaps, reserve syncs; maintain a live graph of pools/reserves | new — `bot/src/watch` |
| **Detect** | find negative-cost cycles across the pool graph (2-hop cross-DEX, 3-hop triangular); rank by est. profit | new — but math is bounded bigint (kelly-style discipline) |
| **Simulate** | run the candidate route through a forked node / batched eth_call; compute exact out, decode reverts | **defi-risk-kit** simulate + fork harness ~directly |
| **Build** | size the flash loan, encode `Plan{loanToken, loanAmount, minProfit, steps[]}`, pick router calldata | **defi-risk-kit** bundle + Morpho adapter |
| **Submit** | private relay if the chain has one; else public mempool with a calibrated gas/priority bid | new — chain-specific |
| **Settle** | watch inclusion, record realized PnL, alert (TG), sweep any dust via `rescue` | **kelly** logging/gating + smoke-check TG bot pattern |

## What "low capital risk" precisely means

- **Principal: safe.** Flash-loan funded; `ArbExecutor` reverts unless final balance ≥ owed +
  minProfit. A losing or honeypot route reverts atomically — you lose nothing you own.
- **Gas: at risk on public-mempool chains.** With a private relay (Flashbots/Jito-style), a
  losing bundle is simply not included → no gas. **Without one** (likely on brand-new chains),
  your tx lands and reverts, and you **pay gas for the revert**. This is the real running cost of
  long-tail arb. Mitigations: bid gas only when simulated margin >> gas; batch/dedupe attempts;
  prefer chains/venues with private orderflow once they exist.
- **Time + infra: the true cost.** A dedicated RPC captures ~8× more fills than public RPC.
  Budget for a paid node on the target chain; that spend is the difference between profitable and
  not, and it's an ongoing burn whether or not you find edges.

## Security / threat model (read before going live)

The failure that kills arb bots is not a bad trade — the profit gate catches those — it's a
**counter-MEV honeypot** (see JaredFromSubway, $7.5M). Attacker deploys fake WETH/USDC pools that
feed your simulator small *real* profits to "prove" a route, then drains your **standing approval**
via `transferFrom`. Layered defenses in this design:

1. **No standing approvals** — `ArbExecutor` approves the exact amount per step and resets to 0
   immediately after. Nothing to drain between txs. (Also sidesteps USDT approve-from-nonzero.)
2. **Target allowlist** — the route may only call vetted routers (`setAllowedTarget`). The bot
   cannot be tricked into calling an attacker contract directly.
3. **Profit gate on the final balance** — if a malicious hop ate intermediate tokens, the final
   loan-token balance won't cover repayment → revert. Principal protected regardless of route.
4. **Off-chain token screening** — before enabling a new token/pool, run audit checklist v4:
   transfer hooks, owner-only functions, odd selectors, blocklist/upgradeability. A malicious
   token can ride through a *legit* router, so screening is not optional.

Residual risks to track: reorgs (a landed arb un-lands), chain halts, your own executor bugs
(audit it — you have the skill), RPC lying/lagging, and the allowlist getting stale as new DEXs
launch (the long-tail tension: new pools are where edges AND honeypots both live).

## Non-negotiables

- Hot key isolated from every other identity/wallet; only ever in `.env`; small float, sweep
  profits out regularly.
- Start in **simulate-only / paper** mode (kelly discipline): log what you *would* have submitted
  and its outcome, for days, before a single live tx. Validate detection + simulation accuracy
  against reality first.
- Every live path gated behind an explicit flag; default paper.
