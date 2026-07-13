# Reuse map + MVP plan

## What you already have vs the gap

| Need | Have? | From |
| --- | --- | --- |
| viem infra, typed chain clients | ✅ | defi-risk-kit |
| fork / eth_call simulation + revert decoding | ✅ | defi-risk-kit `simulate/` (this is ~half the bot) |
| Morpho adapter (flash-loan source) + bundle building | ✅ | defi-risk-kit `adapters/`, `bundle/` |
| oracle drift / staleness thinking (for price sanity) | ✅ | defi-risk-kit `oracle/` |
| paper-default / live-gated execution discipline | ✅ | kelly |
| logging + Telegram alerting pattern | ✅ | kelly / smoke-check TG bot |
| token screening / honeypot detection | ✅ (as a method) | audit checklist v4 |
| **on-chain executor (flash-loan + safety envelope)** | ✅ skeleton | `contracts/ArbExecutor.sol` (this repo) |
| **new-pool / swap watcher + pool graph** | ❌ | build — `bot/src/watch` |
| **negative-cycle detection across the graph** | ❌ | build — `bot/src/detect` |
| **submission (relay/public mempool + gas bidding)** | ❌ | build — chain-specific |
| **fast RPC / node on target chain** | ❌ | provision (paid) |

**Roughly 50–60% of the machine already exists in defi-risk-kit + kelly.** The genuinely new
work is watch → detect → submit, plus provisioning a good node.

## MVP plan (validate before scaling; principal is safe, so the risk is wasted time)

- **M0 — decide + provision.** Run `docs/00` week-1 checklist on HyperEVM: flash-loan source,
  DEX/router list, private-orderflow? atomicity of HyperCore path, RPC. Deploy `ArbExecutor` to a
  testnet/fork, unit-test the safety envelope (profit gate reverts; approval resets to 0;
  non-allowlisted target reverts; callback rejects non-provider + no-op).
- **M1 — simulate-only engine.** watch (new pools + reserves) → detect (2-hop cross-DEX) →
  simulate (defi-risk-kit) → **log the Plan it *would* submit + the realized-if-executed PnL.**
  No live tx. Run for days; measure detection precision and simulation-vs-reality error.
- **M2 — first live, tiny.** Flip one path live behind a flag, minimal size, tight `minProfit`.
  Confirm end-to-end: flash loan → route → profit gate → repay → profit lands. Watch gas-bleed on
  losing races; measure real net after gas.
- **M3 — widen.** Add triangular (3-hop), more routers (each screened), better gas/relay strategy.
  Point the same engine at Monad (config + router allowlist) to compare edge density.
- **M4 — harden + observe.** Reorg handling, alerting, dust sweeping, kill-switch; a small
  dashboard of attempts/fills/PnL.

Honest gate: if M1 shows detections are rare or simulation error is high, or M2 net-after-gas is
negative, **stop** — the edge on that chain is too thin. The whole point of the paper phase is to
kill it cheaply before spending on infra and gas.

## Security TODO before any live key touches this

- [ ] Audit `ArbExecutor.sol` yourself (checklist v4): callback auth, reentrancy, approval resets,
      profit-gate math, rescue access. It holds transient custody of borrowed funds.
- [ ] Multi-provider flash loan (Morpho 0-fee default; Aave 0.05% fee handling; Balancer) — the
      `owed = assets` line is Morpho-specific; fee providers need `owed = assets + fee`.
- [ ] Confirm target chain is Cancun+ (EIP-1153) or swap the transient guard for a storage guard.
- [ ] Hot-key wallet: fresh, isolated, small float, sweep profits; key only in `.env`.
