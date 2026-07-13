/**
 * On-chain verification of candidate HyperEVM addresses before they touch config.
 * NEVER trust an address from docs/explorer alone — verify it has code and behaves as expected.
 * Run: COREPACK_ENABLE_STRICT=0 tsx scripts/verify-hyperevm.ts
 */
import { createPublicClient, getAddress, http, parseAbi } from 'viem'
import type { Address } from 'viem'

const RPC = process.env.HYPEREVM_RPC_URL ?? 'https://rpc.hyperliquid.xyz/evm'
const client = createPublicClient({ transport: http(RPC) })

const erc20 = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
])
const v2router = parseAbi(['function factory() view returns (address)', 'function WETH() view returns (address)'])
const v2factory = parseAbi(['function allPairsLength() view returns (uint256)'])
const v3router = parseAbi(['function factory() view returns (address)'])
const aavePool = parseAbi(['function ADDRESSES_PROVIDER() view returns (address)'])

// Candidates (docs + explorer). Some conflict on purpose — verification resolves it.
const C = {
  WHYPE: '0x5555555555555555555555555555555555555555',
  USDT0: '0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb',
  V2_FACTORY: '0x4df039804873717bff7d03694fb941cf0469b79e',
  V2_ROUTER_docs: '0xda0f518d521e0dE83fAdC8500C2D21b6a6C39bF9',
  V2_ROUTER_explorer: '0xb4a9C4e6Ea8E2191d2FA5B380452a634Fb21240A',
  V3_SWAPROUTER: '0x4e2960a8cd19b467b82d26d83facb0fae26b094d',
  HYPERLEND_POOL: '0x00A89d7a5A02160f20150EbEA7a2b5E4879A1A8b',
  HYPERLEND_PROVIDER: '0x72c98246a98bFe64022a3190e7710E157497170C',
} as const

async function hasCode(a: Address): Promise<boolean> {
  const code = await client.getCode({ address: a })
  return !!code && code !== '0x'
}

async function main() {
  const cid = await client.getChainId()
  console.log(`chainId=${cid} (expect 999)\n`)

  for (const [name, addr] of Object.entries(C)) {
    const a = getAddress(addr)
    const code = await hasCode(a).catch(() => false)
    let probe = ''
    try {
      if (name === 'WHYPE' || name === 'USDT0') {
        const [sym, dec] = await Promise.all([
          client.readContract({ address: a, abi: erc20, functionName: 'symbol' }),
          client.readContract({ address: a, abi: erc20, functionName: 'decimals' }),
        ])
        probe = `symbol=${sym} decimals=${dec}`
      } else if (name.startsWith('V2_ROUTER')) {
        const f = await client.readContract({ address: a, abi: v2router, functionName: 'factory' })
        const matches = f.toLowerCase() === C.V2_FACTORY.toLowerCase()
        probe = `factory()=${f} ${matches ? '✅ matches V2_FACTORY' : '❌ NOT the docs factory'}`
      } else if (name === 'V2_FACTORY') {
        const n = await client.readContract({ address: a, abi: v2factory, functionName: 'allPairsLength' })
        probe = `allPairsLength=${n}`
      } else if (name === 'V3_SWAPROUTER') {
        const f = await client.readContract({ address: a, abi: v3router, functionName: 'factory' })
        probe = `factory()=${f}  ← V3 factory (discovered)`
      } else if (name === 'HYPERLEND_POOL') {
        const p = await client.readContract({ address: a, abi: aavePool, functionName: 'ADDRESSES_PROVIDER' })
        const matches = p.toLowerCase() === C.HYPERLEND_PROVIDER.toLowerCase()
        probe = `ADDRESSES_PROVIDER()=${p} ${matches ? '✅ matches provider' : '❌ mismatch'}`
      }
    } catch (e) {
      probe = `probe failed: ${String(e).slice(0, 80)}`
    }
    console.log(`${code ? '✓code' : '✗NOCODE'}  ${name.padEnd(20)} ${a}  ${probe}`)
  }
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
