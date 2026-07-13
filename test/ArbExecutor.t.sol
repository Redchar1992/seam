// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ArbExecutor} from "../contracts/ArbExecutor.sol";

// ------------------------------------------------------------------ mocks

contract MockERC20 {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amt) external {
        balanceOf[to] += amt;
    }

    function approve(address spender, uint256 amt) external returns (bool) {
        allowance[msg.sender][spender] = amt;
        return true;
    }

    function transfer(address to, uint256 amt) external returns (bool) {
        balanceOf[msg.sender] -= amt;
        balanceOf[to] += amt;
        return true;
    }

    function transferFrom(address from, address to, uint256 amt) external returns (bool) {
        uint256 a = allowance[from][msg.sender];
        require(a >= amt, "allowance");
        if (a != type(uint256).max) allowance[from][msg.sender] = a - amt;
        balanceOf[from] -= amt;
        balanceOf[to] += amt;
        return true;
    }
}

/// Morpho Blue flashLoan: 0-fee. Send assets → callback → pull assets back.
contract MockMorpho {
    MockERC20 public immutable token;

    constructor(MockERC20 t) {
        token = t;
    }

    function flashLoan(address _token, uint256 assets, bytes calldata data) external {
        require(_token == address(token), "token");
        token.transfer(msg.sender, assets);
        ArbExecutor(msg.sender).onMorphoFlashLoan(assets, data);
        token.transferFrom(msg.sender, address(this), assets);
    }
}

/// Aave-v3-style pool (HyperLend): charges premiumBps. Send amount → executeOperation →
/// pull amount+premium back. `initiator` = the caller (= the executor/receiver).
contract MockAavePool {
    MockERC20 public immutable token;
    uint256 public immutable premiumBps;

    constructor(MockERC20 t, uint256 _premiumBps) {
        token = t;
        premiumBps = _premiumBps;
    }

    function flashLoanSimple(
        address receiver,
        address asset,
        uint256 amount,
        bytes calldata params,
        uint16
    ) external {
        require(asset == address(token), "asset");
        uint256 premium = (amount * premiumBps) / 10_000;
        token.transfer(receiver, amount);
        bool ok = ArbExecutor(receiver).executeOperation(asset, amount, premium, receiver, params);
        require(ok, "cb false");
        token.transferFrom(receiver, address(this), amount + premium);
    }
}

/// Benign DEX: pull `amountIn` of tokenIn via approval, pay out `amountOut` of tokenOut.
contract MockRouter {
    function swap(address tokenIn, uint256 amountIn, address tokenOut, uint256 amountOut) external {
        MockERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        MockERC20(tokenOut).transfer(msg.sender, amountOut);
    }
}

/// Counter-MEV honeypot: on swap, tries to drain the caller's standing approval of `loot`.
contract MockHoneypot {
    address public immutable loot;

    constructor(address _loot) {
        loot = _loot;
    }

    function swap(address, uint256, address, uint256) external {
        uint256 a = MockERC20(loot).allowance(msg.sender, address(this));
        if (a > 0) MockERC20(loot).transferFrom(msg.sender, address(this), a);
    }
}

// ------------------------------------------------------------------ tests

contract ArbExecutorTest is Test {
    MockERC20 L;
    MockMorpho morpho;
    MockAavePool aave;
    MockRouter router;
    ArbExecutor exec;

    address receiver = address(0xBEEF);
    uint256 constant LOAN = 1_000e18;
    uint256 constant AAVE_PREMIUM_BPS = 5; // 0.05%
    uint256 constant PREMIUM = (LOAN * AAVE_PREMIUM_BPS) / 10_000; // 0.5e18

    function setUp() public {
        L = new MockERC20();
        morpho = new MockMorpho(L);
        aave = new MockAavePool(L, AAVE_PREMIUM_BPS);
        router = new MockRouter();
        exec = new ArbExecutor(address(morpho), address(aave));
        exec.setAllowedTarget(address(router), true);

        L.mint(address(morpho), 10_000e18);
        L.mint(address(aave), 10_000e18);
        L.mint(address(router), 10_000e18);
    }

    /// One-step profitable cycle: router returns LOAN + `gain` of the same token.
    function _plan(uint256 gain, uint256 minProfit, address target) internal view returns (ArbExecutor.Plan memory p) {
        ArbExecutor.Step[] memory steps = new ArbExecutor.Step[](1);
        steps[0] = ArbExecutor.Step({
            target: target,
            approveToken: address(L),
            approveAmount: LOAN,
            callData: abi.encodeWithSelector(MockRouter.swap.selector, address(L), LOAN, address(L), LOAN + gain)
        });
        p = ArbExecutor.Plan({
            loanToken: address(L),
            loanAmount: LOAN,
            minProfit: minProfit,
            profitReceiver: receiver,
            steps: steps
        });
    }

    // -------------------------------------------------- Morpho path (0-fee)

    function test_morpho_profitable_paysProfit_andRepays() public {
        exec.run(ArbExecutor.Provider.Morpho, _plan(5e18, 1e18, address(router)));
        assertEq(L.balanceOf(receiver), 5e18, "profit (no premium)");
        assertEq(L.balanceOf(address(exec)), 0);
        assertEq(L.balanceOf(address(morpho)), 10_000e18, "repaid in full");
    }

    function test_morpho_unprofitable_reverts() public {
        vm.expectRevert(abi.encodeWithSelector(ArbExecutor.Unprofitable.selector, LOAN + 1e18, LOAN + 2e18));
        exec.run(ArbExecutor.Provider.Morpho, _plan(1e18, 2e18, address(router)));
        assertEq(L.balanceOf(address(morpho)), 10_000e18);
    }

    // -------------------------------------------------- Aave path (premium)

    function test_aave_profitable_paysProfit_netOfPremium() public {
        exec.run(ArbExecutor.Provider.Aave, _plan(5e18, 1e18, address(router)));
        // profit = gain - premium = 5 - 0.5
        assertEq(L.balanceOf(receiver), 5e18 - PREMIUM, "profit net of premium");
        assertEq(L.balanceOf(address(exec)), 0);
        assertEq(L.balanceOf(address(aave)), 10_000e18 + PREMIUM, "pool repaid principal + premium");
    }

    function test_aave_unprofitable_whenPremiumNotCovered() public {
        // gain 0.3e18 < premium 0.5e18 → owed (LOAN+premium) not covered even at minProfit 0
        uint256 owed = LOAN + PREMIUM;
        vm.expectRevert(abi.encodeWithSelector(ArbExecutor.Unprofitable.selector, LOAN + 3e17, owed));
        exec.run(ArbExecutor.Provider.Aave, _plan(3e17, 0, address(router)));
        assertEq(L.balanceOf(address(aave)), 10_000e18, "pool whole");
    }

    function test_aave_executeOperation_rejectsNonPool() public {
        vm.prank(address(0xdead));
        vm.expectRevert(ArbExecutor.NotProvider.selector);
        exec.executeOperation(address(L), LOAN, PREMIUM, address(exec), "");
    }

    function test_aave_executeOperation_rejectsBadInitiator() public {
        vm.prank(address(aave));
        vm.expectRevert(ArbExecutor.BadInitiator.selector);
        exec.executeOperation(address(L), LOAN, PREMIUM, address(0xbad), "");
    }

    function test_providerUnset_reverts() public {
        ArbExecutor mOnly = new ArbExecutor(address(morpho), address(0));
        vm.expectRevert(ArbExecutor.ProviderUnset.selector);
        mOnly.run(ArbExecutor.Provider.Aave, _plan(5e18, 1e18, address(router)));

        ArbExecutor aOnly = new ArbExecutor(address(0), address(aave));
        vm.expectRevert(ArbExecutor.ProviderUnset.selector);
        aOnly.run(ArbExecutor.Provider.Morpho, _plan(5e18, 1e18, address(router)));
    }

    // -------------------------------------------------- shared safety envelope

    function test_approval_isResetToZero_afterStep() public {
        exec.run(ArbExecutor.Provider.Morpho, _plan(5e18, 1e18, address(router)));
        assertEq(L.allowance(address(exec), address(router)), 0, "no standing approval");
        exec.run(ArbExecutor.Provider.Aave, _plan(5e18, 1e18, address(router)));
        assertEq(L.allowance(address(exec), address(router)), 0, "no standing approval (aave)");
    }

    function test_honeypot_cannotDrain_becauseNoStandingApproval() public {
        MockHoneypot trap = new MockHoneypot(address(L));
        exec.setAllowedTarget(address(trap), true);
        vm.expectRevert(); // honeypot pays nothing back → Unprofitable
        exec.run(ArbExecutor.Provider.Morpho, _plan(5e18, 1e18, address(trap)));
        assertEq(L.balanceOf(address(exec)), 0);
        assertEq(L.balanceOf(address(morpho)), 10_000e18);
        assertEq(L.balanceOf(address(trap)), 0, "honeypot got nothing (tx reverted)");
    }

    function test_nonAllowlistedTarget_reverts() public {
        MockRouter rogue = new MockRouter();
        vm.expectRevert(abi.encodeWithSelector(ArbExecutor.TargetNotAllowed.selector, address(rogue)));
        exec.run(ArbExecutor.Provider.Morpho, _plan(5e18, 1e18, address(rogue)));
    }

    function test_run_onlyOwner() public {
        vm.prank(address(0xdead));
        vm.expectRevert(ArbExecutor.NotOwner.selector);
        exec.run(ArbExecutor.Provider.Morpho, _plan(5e18, 1e18, address(router)));
    }

    function test_morphoCallback_rejectsNonProvider() public {
        vm.prank(address(0xdead));
        vm.expectRevert(ArbExecutor.NotProvider.selector);
        exec.onMorphoFlashLoan(LOAN, "");
    }

    function test_morphoCallback_rejectsWhenNoActiveOp() public {
        vm.prank(address(morpho));
        vm.expectRevert(ArbExecutor.NoActiveOp.selector);
        exec.onMorphoFlashLoan(LOAN, "");
    }

    function test_admin_onlyOwner() public {
        vm.startPrank(address(0xdead));
        vm.expectRevert(ArbExecutor.NotOwner.selector);
        exec.setAllowedTarget(address(1), true);
        vm.expectRevert(ArbExecutor.NotOwner.selector);
        exec.setOwner(address(1));
        vm.expectRevert(ArbExecutor.NotOwner.selector);
        exec.rescue(address(L), address(1), 1);
        vm.stopPrank();
    }

    function test_rescue_sweepsDust() public {
        L.mint(address(exec), 42e18);
        exec.rescue(address(L), receiver, 42e18);
        assertEq(L.balanceOf(receiver), 42e18);
    }
}
