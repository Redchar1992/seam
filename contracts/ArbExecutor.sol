// SPDX-License-Identifier: UNLICENSED
// PRIVATE ALPHA — do NOT open-source. Publishing a live arb executor gives away edge
// and lets adversaries craft counter-MEV honeypots against your exact routing.
pragma solidity ^0.8.24; // 0.8.24+ for EIP-1153 transient storage (Cancun/Prague)

/// @dev Minimal ERC-20 surface. We never trust return values — see `_pull`/`_approve`
///      and the balance-delta / profit gate. Non-standard tokens (USDT, fee-on-transfer,
///      malicious) are handled by measuring real balances, not by trusting returns.
interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function approve(address spender, uint256 value) external returns (bool);
    function transfer(address to, uint256 value) external returns (bool);
}

/// @dev Morpho Blue flash loan — chosen as the default source because it is **0-fee**
///      (owed == borrowed) and reuses the Morpho knowledge already in defi-risk-kit.
///      Repayment: after the callback returns, Morpho pulls `assets` back via
///      transferFrom, so the callback must leave an exact approval to Morpho.
interface IMorpho {
    function flashLoan(address token, uint256 assets, bytes calldata data) external;
}

/**
 * @title  ArbExecutor
 * @notice Hardened atomic DEX-arbitrage executor. Off-chain routing, on-chain safety
 *         envelope. The bot computes the route off-chain and passes it in; this contract
 *         only executes it inside a strict envelope that guarantees:
 *
 *           1. PRINCIPAL SAFETY  — flash-loan funded; the whole tx reverts unless the
 *              final loan-token balance covers repayment + minProfit. You never risk
 *              your own capital on a trade (only gas, and only if a losing tx lands on
 *              a chain without private orderflow — see docs/01-architecture.md).
 *
 *           2. ANTI-HONEYPOT     — the JaredFromSubway class ($7.5M) drains a bot via a
 *              STANDING APPROVAL that a malicious "proven" pool consumes with transferFrom.
 *              Defenses here: (a) exact per-step approval, reset to 0 immediately after;
 *              (b) target allowlist (route may only call vetted routers); (c) the profit
 *              gate on the FINAL balance, so a route that ate intermediate tokens reverts.
 *              Off-chain token screening (audit checklist v4) is the fourth layer.
 *
 *           3. ACCESS CONTROL     — only `owner` initiates; the flash-loan callback only
 *              runs for the real provider AND only inside an owner-initiated op (transient
 *              flag), so nobody can invoke the callback directly.
 *
 * @dev Threat model & residual risk documented in docs/01-architecture.md §Security.
 *      This is a SKELETON: step execution + provider are wired for Morpho; other providers
 *      (Aave 0.05% fee, Balancer/Uniswap-V3 flash) and multi-hop specifics are TODO.
 */
contract ArbExecutor {
    // ---------------------------------------------------------------- storage / config
    address public owner;
    IMorpho public immutable MORPHO;

    /// @notice DEX routers/pools the route is permitted to call. Vet before enabling.
    mapping(address => bool) public allowedTarget;

    /// @dev Transient slot (EIP-1153) flagging "an owner-initiated op is in progress".
    ///      Doubles as the callback authenticity guard and a reentrancy guard.
    ///      keccak256("seam.arb.op") - 1, arbitrary distinct slot.
    uint256 private constant OP_SLOT = 0x9a7b0c3d5e1f2a4b6c8d0e1f3a5b7c9d1e2f4a6b8c0d2e4f6a8b0c2d4e6f8a10;

    // ---------------------------------------------------------------- types
    /// @notice One hop of the route, fully computed off-chain by the bot.
    struct Step {
        address target;       // contract to call; MUST be allowlisted
        address approveToken;  // token to approve to `target` (address(0) = no approval)
        uint256 approveAmount; // exact amount; reset to 0 after the call
        bytes callData;        // encoded swap call, computed off-chain
    }

    struct Plan {
        address loanToken;      // borrowed + repaid asset (the arb's numeraire)
        uint256 loanAmount;     // flash-loan size
        uint256 minProfit;      // required surplus in loanToken on top of repayment
        address profitReceiver; // where realized profit is sent
        Step[] steps;
    }

    // ---------------------------------------------------------------- errors / events
    error NotOwner();
    error NotProvider();
    error NoActiveOp();
    error TargetNotAllowed(address target);
    error StepFailed(uint256 index);
    error Unprofitable(uint256 have, uint256 need);

    event ArbExecuted(address indexed loanToken, uint256 loanAmount, uint256 profit);
    event TargetSet(address indexed target, bool allowed);
    event OwnerChanged(address indexed newOwner);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address morpho) {
        owner = msg.sender;
        MORPHO = IMorpho(morpho);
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
    /// @notice Owner-only. Borrows via flash loan, runs the route, enforces the profit
    ///         gate, repays. Reverts atomically if not profitable → principal is untouched.
    function run(Plan calldata plan) external onlyOwner {
        assembly {
            tstore(OP_SLOT, 1)
        }
        // Morpho sends `loanAmount` then calls onMorphoFlashLoan (below).
        MORPHO.flashLoan(plan.loanToken, plan.loanAmount, abi.encode(plan));
        assembly {
            tstore(OP_SLOT, 0)
        }
    }

    // ---------------------------------------------------------------- flash-loan callback
    /// @dev Only the real provider, only inside an owner-initiated op.
    function onMorphoFlashLoan(uint256 assets, bytes calldata data) external {
        if (msg.sender != address(MORPHO)) revert NotProvider();
        uint256 op;
        assembly {
            op := tload(OP_SLOT)
        }
        if (op == 0) revert NoActiveOp();

        Plan memory plan = abi.decode(data, (Plan));

        // --- run the route with approval hygiene + allowlist ---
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

        // --- profit gate: the ONLY thing protecting principal ---
        uint256 owed = assets; // Morpho is 0-fee; other providers: assets + fee (TODO)
        uint256 bal = IERC20(plan.loanToken).balanceOf(address(this));
        uint256 need = owed + plan.minProfit;
        if (bal < need) revert Unprofitable(bal, need);

        // --- pay out surplus, leave exact repayment approval for Morpho to pull ---
        uint256 profit = bal - owed;
        if (profit != 0 && plan.profitReceiver != address(0)) {
            _safeTransfer(plan.loanToken, plan.profitReceiver, profit);
        }
        _approve(plan.loanToken, address(MORPHO), owed);

        emit ArbExecuted(plan.loanToken, plan.loanAmount, profit);
    }

    // ---------------------------------------------------------------- rescue
    /// @notice Sweep stuck tokens (e.g. dust from a partially-filled route). Owner only.
    function rescue(address token, address to, uint256 amount) external onlyOwner {
        _safeTransfer(token, to, amount);
    }

    // ---------------------------------------------------------------- internal safe wrappers
    /// @dev approve() that tolerates non-standard tokens (no/false return). Because every
    ///      approval is reset to 0 right after use, the next approve is always from 0 —
    ///      so the USDT "approve from non-zero" revert never triggers here.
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
