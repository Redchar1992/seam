# seam

Private alpha: **atomic on-chain DEX arbitrage** on new EVM chains, flash-loan funded,
revert-if-unprofitable. Codename `seam` (arbitrage trades the seams between markets).

> 🔒 **PRIVATE — never open-source.** A public arb bot gives away edge and lets adversaries
> build counter-MEV honeypots against your exact routing. Keep the repo private forever;
> operational keys live only in `.env` (gitignored), never in git, on a wallet isolated from
> every other identity.

## What this is (and is NOT)

- **IS:** DEX↔DEX atomic arbitrage — both legs on-chain, one transaction, flash-loan funded,
  the whole tx reverts unless profitable. Principal is never at risk (only gas on losing races).
- **NOT:** CEX-DEX (can't be atomic — inventory game, institutional) or cross-chain (bridge
  latency, not revert-safe). Those don't match the low-capital-risk constraint. See
  `docs/01-architecture.md`.

## Layout

- `contracts/ArbExecutor.sol` — hardened executor (flash-loan callback + profit gate +
  approval hygiene + target allowlist + reentrancy guard). The on-chain safety envelope.
- `docs/00-chain-selection.md` — HyperEVM vs Monad; where to start and why.
- `docs/01-architecture.md` — full bot architecture (watch → simulate → build → submit), the
  precise threat model, and where the hidden costs (gas-bleed, honeypots) are.
- `docs/02-reuse-and-plan.md` — how defi-risk-kit / kelly / audit checklist v4 map in, MVP plan.
- `bot/` — off-chain engine (TS/viem), TODO.

## Reused assets

- **defi-risk-kit** (`~/Object/tools/defi-risk-kit`) — viem infra, fork simulation, revert
  decoding, Morpho adapter, bundle building. The simulation engine is ~half the bot.
- **kelly** (`~/Object/kelly`) — paper-default / live-gated execution discipline.
- **audit checklist v4** (`~/Documents/audit/knowledge-base/借贷漏洞-checklist.md`) — token
  screening / honeypot defense.

## Dev

- Contracts: `forge test` (10 tests green — safety envelope verified).
- Bot: `cd bot && COREPACK_ENABLE_STRICT=0 pnpm install && COREPACK_ENABLE_STRICT=0 pnpm test`
  (the env var is needed because `~/package.json` pins yarn via corepack). Paper loop:
  `COREPACK_ENABLE_STRICT=0 CHAIN=hyperevm HYPEREVM_RPC_URL=<url> pnpm paper`.

## Status

Scaffold + design. Executor skeleton written (Morpho 0-fee flash-loan wired; DEX steps + other
providers TODO). Next: pick chain (default HyperEVM), build the off-chain watch→simulate→submit
loop reusing defi-risk-kit.
