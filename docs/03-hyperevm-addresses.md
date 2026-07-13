# HyperEVM addresses — verified on-chain (2026-07-13)

Every address here was checked live via `bot/scripts/verify-hyperevm.ts` + `verify2-hyperevm.ts`
(getCode + probe calls) against `rpc.hyperliquid.xyz/evm` (chainId 999). **Nothing is trusted
from docs alone** — the official HyperSwap docs listed a V2 factory/router with **no code**; the
real ones came from probing the live router's `factory()`.

## Verified ✅

| Role | Address | Verification |
| --- | --- | --- |
| HyperLend Pool (flash loan, Aave-style) | `0x00A89d7a5A02160f20150EbEA7a2b5E4879A1A8b` | `ADDRESSES_PROVIDER()` matches the provider |
| HyperLend PoolAddressesProvider | `0x72c98246a98bFe64022a3190e7710E157497170C` | has code |
| HyperSwap V2 Factory | `0x724412C00059bf7d6ee7d4a1d0D5cd4de3ea1C48` | `allPairsLength()` = 3125 |
| HyperSwap V2 Router02 | `0xb4a9C4e6Ea8E2191d2FA5B380452a634Fb21240A` | `factory()` == the V2 factory above |
| HyperSwap V3 Factory | `0xB1c0fa0B789320044A6F623cFe5eBda9562602E3` | `getPool()` returns real pools |
| HyperSwap V3 SwapRouter | `0x4E2960a8cd19B467b82d26D83fAcb0fAE26b094D` | `factory()` == the V3 factory above |
| WHYPE | `0x5555555555555555555555555555555555555555` | `symbol()`=WHYPE, `decimals()`=18 |
| USDT0 | `0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb` | `symbol()`=USD₮0, `decimals()`=6 |

WHYPE/USDT0 V3 pools exist at **all three fee tiers** (500/3000/10000).

## Dead / wrong (do NOT use — this is why we verify)

| Source | Address | Result |
| --- | --- | --- |
| HyperSwap docs "V2 Factory" | `0x4df039804873717bff7d03694fb941cf0469b79e` | **no code** |
| HyperSwap docs "V2 Router02" | `0xda0f518d521e0dE83fAdC8500C2D21b6a6C39bF9` | **no code** |

## Still missing (leave TODO — not invented)

- **HyperSwap V3 QuoterV2** — not located (docs page 403'd). The V3 **price-read** path is
  validated live (slot0 → sqrtPriceX96), but **exact-input sizing** needs the quoter. Get it from
  hyperevmscan's HyperSwap contract list, then verify getCode + a real `quoteExactInputSingle`.

## Live validation result

Reading the real WHYPE/USDT0 pools and running our own price math:

- V2 pair `0x313cED5d…`: reserves 7.44 WHYPE / 484.7 USDT0 → **~$65.2 / HYPE**
- V3 pools (500/3000/10000): **~$65.0 / $65.1 / $65.5 per HYPE**
- V2↔V3 raw gaps: 22 / 8 / 52 bps — **all within round-trip fees** (V2 30bps + V3 5–100bps), i.e.
  no free arb on this liquid pair, as expected. The price math is correct and cross-kind-consistent
  against real state; detect/simulate already net against fees so these correctly show as no-go.

## Deploy the executor (needs YOUR funded key — not done here)

Read-path validation above needs no key. Deploying `ArbExecutor` does. On testnet (chainId 998)
or mainnet, with a funded, isolated hot key in `.env` (never committed):

```
# constructor(morpho, aavePool): HyperEVM → morpho=0, aavePool=HyperLend Pool
forge create contracts/ArbExecutor.sol:ArbExecutor \
  --rpc-url $HYPEREVM_RPC_URL --private-key $DEPLOYER_KEY \
  --constructor-args 0x0000000000000000000000000000000000000000 0x00A89d7a5A02160f20150EbEA7a2b5E4879A1A8b
# then: setAllowedTarget(router) for each DEX router you'll route through.
```
Start on testnet; keep the key isolated; sweep profits; small float only.
