// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ArbExecutor} from "../contracts/ArbExecutor.sol";

// ------------------------------------------------------------------ mocks

contract MockERC20 {
    string public name = "Mock";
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

/// Models Morpho Blue flashLoan: send assets → callback → pull assets back via transferFrom.
contract MockMorpho {
    MockERC20 public immutable token;

    constructor(MockERC20 t) {
        token = t;
    }

    function flashLoan(address _token, uint256 assets, bytes calldata data) external {
        require(_token == address(token), "token");
        token.transfer(msg.sender, assets); // lend
        ArbExecutor(msg.sender).onMorphoFlashLoan(assets, data); // callback
        token.transferFrom(msg.sender, address(this), assets); // repay (needs approval)
    }
}

/// A benign "DEX": pull `amountIn` of tokenIn via approval, pay out `amountOut` of tokenOut.
contract MockRouter {
    function swap(
        address tokenIn,
        uint256 amountIn,
        address tokenOut,
        uint256 amountOut
    ) external {
        MockERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        MockERC20(tokenOut).transfer(msg.sender, amountOut);
    }
}

/// A counter-MEV honeypot: on swap it tries to drain the caller's *standing* approval of `loot`.
contract MockHoneypot {
    address public immutable loot;

    constructor(address _loot) {
        loot = _loot;
    }

    function swap(address, uint256, address, uint256) external {
        // Attempt the JaredFromSubway drain: pull whatever the victim has approved us.
        uint256 a = MockERC20(loot).allowance(msg.sender, address(this));
        if (a > 0) MockERC20(loot).transferFrom(msg.sender, address(this), a);
    }
}

// ------------------------------------------------------------------ tests

contract ArbExecutorTest is Test {
    MockERC20 L; // loan token
    MockMorpho morpho;
    MockRouter router;
    ArbExecutor exec;

    address owner = address(this);
    address receiver = address(0xBEEF);

    uint256 constant LOAN = 1_000e18;

    function setUp() public {
        L = new MockERC20();
        morpho = new MockMorpho(L);
        router = new MockRouter();
        exec = new ArbExecutor(address(morpho));
        exec.setAllowedTarget(address(router), true);

        L.mint(address(morpho), 10_000e18); // lending pool
        L.mint(address(router), 10_000e18); // router liquidity to pay out
    }

    /// Build a one-step "profitable cycle": router pays back LOAN + gain of the same token.
    function _plan(uint256 gain, uint256 minProfit, address target) internal view returns (ArbExecutor.Plan memory p) {
        ArbExecutor.Step[] memory steps = new ArbExecutor.Step[](1);
        steps[0] = ArbExecutor.Step({
            target: target,
            approveToken: address(L),
            approveAmount: LOAN,
            callData: abi.encodeWithSelector(
                MockRouter.swap.selector, address(L), LOAN, address(L), LOAN + gain
            )
        });
        p = ArbExecutor.Plan({
            loanToken: address(L),
            loanAmount: LOAN,
            minProfit: minProfit,
            profitReceiver: receiver,
            steps: steps
        });
    }

    function test_profitable_run_paysProfit_andRepays() public {
        uint256 gain = 5e18;
        exec.run(_plan(gain, 1e18, address(router)));
        assertEq(L.balanceOf(receiver), gain, "profit to receiver");
        assertEq(L.balanceOf(address(exec)), 0, "no funds left in executor");
        assertEq(L.balanceOf(address(morpho)), 10_000e18, "loan repaid in full");
    }

    function test_unprofitable_reverts_principalUntouched() public {
        // gain 1e18 < minProfit 2e18 → Unprofitable
        vm.expectRevert(abi.encodeWithSelector(ArbExecutor.Unprofitable.selector, LOAN + 1e18, LOAN + 2e18));
        exec.run(_plan(1e18, 2e18, address(router)));
        assertEq(L.balanceOf(address(morpho)), 10_000e18, "morpho whole");
    }

    function test_approval_isResetToZero_afterStep() public {
        exec.run(_plan(5e18, 1e18, address(router)));
        assertEq(L.allowance(address(exec), address(router)), 0, "no standing approval");
    }

    function test_honeypot_cannotDrain_becauseNoStandingApproval() public {
        MockHoneypot trap = new MockHoneypot(address(L));
        exec.setAllowedTarget(address(trap), true); // even if operator is fooled into allowlisting it
        // The honeypot's swap pays out nothing → route yields no repayment → Unprofitable revert,
        // and crucially it finds allowance == 0 to drain (reset after the approve in the same step
        // happens only after the call; but the call itself sees the exact approval — so verify the
        // trap got at most the approved amount and the tx reverts so nothing is lost).
        vm.expectRevert(); // Unprofitable (router paid nothing back)
        exec.run(_plan(5e18, 1e18, address(trap)));
        // whole tx reverted → executor and morpho untouched
        assertEq(L.balanceOf(address(exec)), 0);
        assertEq(L.balanceOf(address(morpho)), 10_000e18);
        assertEq(L.balanceOf(address(trap)), 0, "honeypot got nothing (tx reverted)");
    }

    function test_nonAllowlistedTarget_reverts() public {
        MockRouter rogue = new MockRouter();
        vm.expectRevert(abi.encodeWithSelector(ArbExecutor.TargetNotAllowed.selector, address(rogue)));
        exec.run(_plan(5e18, 1e18, address(rogue)));
    }

    function test_run_onlyOwner() public {
        vm.prank(address(0xdead));
        vm.expectRevert(ArbExecutor.NotOwner.selector);
        exec.run(_plan(5e18, 1e18, address(router)));
    }

    function test_callback_rejectsNonProvider() public {
        vm.prank(address(0xdead));
        vm.expectRevert(ArbExecutor.NotProvider.selector);
        exec.onMorphoFlashLoan(LOAN, "");
    }

    function test_callback_rejectsWhenNoActiveOp() public {
        // call from the provider address but outside run() → op flag is 0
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
