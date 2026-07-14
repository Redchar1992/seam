# seam

A chain-agnostic **atomic DEX-arbitrage engine** for EVM chains — hardened flash-loan executor
(Solidity) + off-chain detection/simulation (TypeScript/viem). Built to explore on-chain MEV
engineering rigorously: **every contract address is verified on-chain, never trusted from docs**,
and the whole pipeline is validated against real mainnet state in paper mode before any key is used.

> Codename `seam` — arbitrage trades the seams between markets.

## What it does

Detects DEX↔DEX price dislocations, and for a candidate builds a **flash-loan-funded atomic
bundle** (borrow → swap → swap → repay) that reverts unless profitable — so principal is never at
risk, only gas on a losing race. Runs on HyperEVM and Monad from the same code by config.

```
 WATCH ────────► DETECT ─────────► SIMULATE ───────► BUILD ─────────► SUBMIT
 seed pools      V2×V2 exact +     walk the route:   flash-loan +     private relay if any,
 from live       cross-kind gap    V2 off reserves,  router calldata  else public mempool
 factories       (liquidity-       V3 via QuoterV2   → executor Plan   + gas bid   [M2]
 (V2 getPair,    filtered)         net of premium
  V3 getPool)                      + gas
```

## Architecture

**Contracts** (`contracts/`, Foundry, 15 tests)
- `ArbExecutor.sol` — hardened atomic executor. Off-chain routing, on-chain **safety envelope**:
  - **principal safety** — the tx reverts unless the final balance covers `owed` (+ premium) + minProfit;
  - **dual flash-loan providers** — Morpho (0-fee) and Aave-style/HyperLend (premium) behind one shared `_settle`;
  - **anti-honeypot** — exact per-step approval reset to 0, target allowlist, and a final-balance profit gate
    (defends the [JaredFromSubway $7.5M counter-MEV honeypot](https://www.blockaid.io/blog/the-predator-becomes-the-prey-how-a-counter-mev-honeypot-drained-75m-from-jaredfromsubway) class);
  - **access control** — owner-only entry; callbacks require the real provider + an active op (EIP-1153 transient guard).

**Bot** (`bot/`, TypeScript + viem, chain-agnostic, 16 tests)
- `amm.ts` — constant-product math (bigint) + optimal two-pool arb (ternary search)
- `v3.ts` — Uniswap-V3 concentrated-liquidity: `sqrtPriceX96` ↔ price (Q96), QuoterV2 exact-input
- `detect.ts` — exact V2×V2 sizing + cross-kind (V2↔V3) gap detection with a **liquidity filter**
- `simulate.ts` — walks a route hop-by-hop (V2 off cached reserves, V3 via the real quoter), net of premium
- `load.ts` / `graph.ts` — seed pools from live factories; poll-refresh reserves/`slot0`/`liquidity`
- `config.ts` — HyperEVM + Monad, **all addresses verified on-chain** (see `scripts/`)
- `index.ts` — paper-mode loop (default; live is opt-in and separate)

**Verification scripts** (`bot/scripts/`) — the rigor: `verify-*.ts` check every candidate address
(getCode + probe/cross-check), `discover-tokens.ts` enumerates real factory pairs to find liquid
tokens, `check-cross-dex.ts` evaluates an actual round-trip.

## What building it against real chains taught me

The interesting part isn't the code — it's what running against live state surfaced:

1. **Docs lie; the chain doesn't.** HyperSwap's official docs listed a V2 factory/router with **no
   code** on-chain. The real ones came from probing a live router's `factory()`. Every address in
   `config.ts` is therefore on-chain-verified, not copied.
2. **Empty pools produce garbage prices.** A naive cross-pool price gap flagged "5×10⁵² bps" arbs —
   uninitialized/empty pools. Fixed with a liquidity filter (V3 `liquidity()`, V2 reserve floors).
3. **A unit bug only real gas exposes.** The net-profit calc subtracted raw wei gas from a
   loan-token-denominated profit, producing impossible "−42M USDT0" losses. Gas must be converted
   to loan-token units first.
4. **A spot-price gap is not arbitrage.** A 16 bps HyperSwap↔Hybra gap looked promising; the actual
   round-trip (both quoters, real sizes) lost money — the buy-side slippage/concentrated-liquidity
   asymmetry kills it. Paper mode caught it before any capital moved.

**Honest conclusion:** across HyperEVM (2 DEXs, 15 pairs) and Monad (2 DEXs), there is **no
profitable atomic arb on the established liquid pairs** — as an efficient market should have. The
project's value is the engine and the engineering discipline, not a magic-money claim.

## Verified deployments (on-chain, 2026-07-14)

| Chain | Flash loan | DEXs | Base tokens |
| --- | --- | --- | --- |
| HyperEVM (999) | HyperLend (Aave-style) | HyperSwap V2/V3 (+QuoterV2), Hybra CL V3 | USDT0, USDC, WHYPE |
| Monad (143) | TBD (Balancer/Morpho present) | Uniswap V2, Uniswap V3 (+QuoterV2) | USDC, WMON |

Details + the dead-address table in `docs/03-hyperevm-addresses.md`.

## Run

```bash
# contracts
forge test                                   # 15 tests

# bot
cd bot && pnpm install && pnpm test          # 16 tests
CHAIN=hyperevm HYPEREVM_RPC_URL=<url> pnpm paper   # paper loop vs real chain (no key, no risk)
CHAIN=monad   MONAD_RPC_URL=<url>    pnpm paper
# on-chain verification
pnpm dlx tsx scripts/verify-hyperevm.ts
```
*(local dev note: this machine's `~/package.json` pins yarn via corepack, so prefix bot pnpm
commands with `COREPACK_ENABLE_STRICT=0`.)*

## Status & roadmap

Paper-complete on two chains. Not wired for live submission (M2: build router calldata + submit).
Next engineering steps: liquidity-aware pool selection + optimal V3 sizing; long-tail new-pool
monitoring; live executor deploy (testnet first). See `docs/` for design, threat model, and the
per-milestone plan.

## License

MIT © Redchar1992
