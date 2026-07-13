// SPDX-License-Identifier: UNLICENSED
// PRIVATE ALPHA — do NOT open-source. Publishing a live arb executor gives away edge
// and lets adversaries craft counter-MEV honeypots against your exact routing.
pragma solidity ^0.8.24; // 0.8.24+ for EIP-1153 transient storage (Cancun/Prague)

/// @dev Minimal ERC-20 surface; we never trust return values (see `_approve`/`_safeTransfer`
///      and the balance-based profit gate). Non-standard tokens are handled by measuring
///      real balances, not by trusting returns.
interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function approve(address spender, uint256 value) external returns (bool);
    function transfer(address to, uint256 value) external returns (bool);
}

/// @dev Morpho Blue flash loan — **0-fee** (owed == assets). Repayment: after the callback
///      returns, Morpho pulls `assets` back via transferFrom → leave an exact approval.
interface IMorpho {
    function flashLoan(address token, uint256 assets, bytes calldata data) external;
}

/// @dev Aave-v3-style flash loan (HyperLend on HyperEVM). Charges a **premium**
///      (owed == amount + premium). Repayment: pool pulls amount+premium via transferFrom.
///      ⚠️ Verify HyperLend matches this exact signature before mainnet.
interface IAavePool {
    function flashLoanSimple(
        address receiverAddress,
        address asset,
        uint256 amount,
        bytes calldata params,
        uint16 referralCode
    ) external;
}

/**
 * @title  ArbExecutor
 * @notice Hardened atomic DEX-arbitrage executor. Off-chain routing, on-chain safety envelope.
 *         Supports two flash-loan providers — Morpho (0-fee) and Aave-style/HyperLend (premium) —
 *         behind one shared `_settle` that holds all the security-critical logic:
 *
 *           1. PRINCIPAL SAFETY — the tx reverts unless the final loan-token balance covers
 *              `owed` (= borrowed, plus premium for Aave) + minProfit. You never risk your own
 *              capital (only gas on losing races on public-mempool chains).
 *           2. ANTI-HONEYPOT — exact per-step approval reset to 0 immediately after; target
 *              allowlist; and the profit gate on the FINAL balance. (JaredFromSubway class, $7.5M.)
 *           3. ACCESS CONTROL — only `owner` initiates; callbacks only run for the real provider,
 *              only inside an owner-initiated op (transient flag), and Aave's callback additionally
 *              requires `initiator == address(this)`.
 *
 * @dev Threat model in docs/01-architecture.md §Security. Deploy per chain with the provider(s)
 *      that chain has: HyperEVM → aavePool = HyperLend, morpho = 0; Monad → morpho/Balancer if
 *      0-fee available. Pass address(0) for an unused provider.
 */
contract ArbExecutor {
    // ---------------------------------------------------------------- storage / config
    address public owner;
    address public immutable morpho; // 0-fee provider (Morpho Blue iface); 0 if unused on this chain
    address public immutable aavePool; // Aave-v3-style provider (HyperLend); 0 if unused

    /// @notice DEX routers/pools the route may call. Vet before enabling.
    mapping(address => bool) public allowedTarget;

    /// @dev Transient slot (EIP-1153): "an owner-initiated op is in progress". Doubles as the
    ///      callback authenticity guard and a reentrancy guard. Arbitrary distinct slot.
    uint256 private constant OP_SLOT = 0x9a7b0c3d5e1f2a4b6c8d0e1f3a5b7c9d1e2f4a6b8c0d2e4f6a8b0c2d4e6f8a10;

    enum Provider {
        Morpho,
        Aave
    }

    // ---------------------------------------------------------------- types
    struct Step {
        address target; // must be allowlisted
        address approveToken; // token approved to `target` (address(0) = none)
        uint256 approveAmount; // exact; reset to 0 after the call
        bytes callData; // encoded swap, computed off-chain
    }

    struct Plan {
        address loanToken;
        uint256 loanAmount;
        uint256 minProfit; // required surplus in loanToken on top of repayment
        address profitReceiver;
        Step[] steps;
    }

    // ---------------------------------------------------------------- errors / events
    error NotOwner();
    error NotProvider();
    error BadInitiator();
    error NoActiveOp();
    error ProviderUnset();
    error AssetMismatch();
    error TargetNotAllowed(address target);
    error StepFailed(uint256 index);
    error Unprofitable(uint256 have, uint256 need);

    event ArbExecuted(address indexed loanToken, uint256 loanAmount, uint256 owed, uint256 profit);
    event TargetSet(address indexed target, bool allowed);
    event OwnerChanged(address indexed newOwner);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address morpho_, address aavePool_) {
        owner = msg.sender;
        morpho = morpho_;
        aavePool = aavePool_;
        emit OwnerChanged(msg.sender);
    }

    // ---------------------------------------------------------------- admin
    function setOwner(address newOwner) external onlyOwner {
        owner = newOwner;
        emit OwnerChanged(newOwner);
    }

    function setAllowedTarget(address target, bool allowed) external onlyOwner {
        allowedTarget[target] = allowed;
        emit TargetSet(target, allowed);
    }

    // ---------------------------------------------------------------- entry
    /// @notice Owner-only. Borrows via the chosen provider, runs the route, enforces the profit
    ///         gate, repays. Reverts atomically if unprofitable → principal untouched.
    function run(Provider provider, Plan calldata plan) external onlyOwner {
        assembly {
            tstore(OP_SLOT, 1)
        }
        if (provider == Provider.Morpho) {
            if (morpho == address(0)) revert ProviderUnset();
            IMorpho(morpho).flashLoan(plan.loanToken, plan.loanAmount, abi.encode(plan));
        } else {
            if (aavePool == address(0)) revert ProviderUnset();
            IAavePool(aavePool).flashLoanSimple(
                address(this), plan.loanToken, plan.loanAmount, abi.encode(plan), 0
            );
        }
        assembly {
            tstore(OP_SLOT, 0)
        }
    }

    // ---------------------------------------------------------------- callbacks
    /// @dev Morpho: 0-fee, owed == assets. Only the provider, only inside an owner op.
    function onMorphoFlashLoan(uint256 assets, bytes calldata data) external {
        if (msg.sender != morpho) revert NotProvider();
        _requireActiveOp();
        Plan memory plan = abi.decode(data, (Plan));
        _settle(plan, assets, morpho);
    }

    /// @dev Aave-style (HyperLend): owed == amount + premium. Provider + initiator + op checked.
    function executeOperation(
        address asset,
        uint256 amount,
        uint256 premium,
        address initiator,
        bytes calldata params
    ) external returns (bool) {
        if (msg.sender != aavePool) revert NotProvider();
        if (initiator != address(this)) revert BadInitiator();
        _requireActiveOp();
        Plan memory plan = abi.decode(params, (Plan));
        if (asset != plan.loanToken) revert AssetMismatch();
        _settle(plan, amount + premium, aavePool);
        return true;
    }

    // ---------------------------------------------------------------- shared settlement
    /// @dev The security-critical core, shared by both providers. `owed` already includes any
    ///      premium; `repayTo` is the provider that will pull `owed` back via transferFrom.
    function _settle(Plan memory plan, uint256 owed, address repayTo) private {
        uint256 n = plan.steps.length;
        for (uint256 i; i < n; ++i) {
            Step memory s = plan.steps[i];
            if (!allowedTarget[s.target]) revert TargetNotAllowed(s.target);
            if (s.approveToken != address(0)) {
                _approve(s.approveToken, s.target, s.approveAmount); // exact
            }
            (bool ok, ) = s.target.call(s.callData);
            if (!ok) revert StepFailed(i);
            if (s.approveToken != address(0)) {
                _approve(s.approveToken, s.target, 0); // reset — defeats standing-approval drain
            }
        }

        // profit gate: the ONLY thing protecting principal. `owed` includes premium (Aave).
        uint256 bal = IERC20(plan.loanToken).balanceOf(address(this));
        uint256 need = owed + plan.minProfit;
        if (bal < need) revert Unprofitable(bal, need);

        uint256 profit = bal - owed;
        if (profit != 0 && plan.profitReceiver != address(0)) {
            _safeTransfer(plan.loanToken, plan.profitReceiver, profit);
        }
        _approve(plan.loanToken, repayTo, owed); // exact repayment allowance for the provider to pull

        emit ArbExecuted(plan.loanToken, plan.loanAmount, owed, profit);
    }

    function _requireActiveOp() private view {
        uint256 op;
        assembly {
            op := tload(OP_SLOT)
        }
        if (op == 0) revert NoActiveOp();
    }

    // ---------------------------------------------------------------- rescue
    function rescue(address token, address to, uint256 amount) external onlyOwner {
        _safeTransfer(token, to, amount);
    }

    // ---------------------------------------------------------------- internal safe wrappers
    /// @dev Because every approval is reset to 0 right after use, the next approve is always from
    ///      0 — so USDT's "approve from non-zero" revert never triggers here.
    function _approve(address token, address spender, uint256 value) private {
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(IERC20.approve.selector, spender, value)
        );
        require(ok && (ret.length == 0 || abi.decode(ret, (bool))), "approve failed");
    }

    function _safeTransfer(address token, address to, uint256 value) private {
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(IERC20.transfer.selector, to, value)
        );
        require(ok && (ret.length == 0 || abi.decode(ret, (bool))), "transfer failed");
    }
}
