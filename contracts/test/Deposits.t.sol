// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {KnockBond} from "../src/KnockBond.sol";
import {NoReturnToken, FeeToken, MockERC20} from "./mocks/Tokens.sol";

contract DepositsTest is Base {
    function _state(bytes32 id) internal view returns (KnockBond.State s) {
        (,,,,, s) = bond.knocks(id);
    }

    function test_open_fullDeposit_setsHeldAndReplyBy() public {
        vm.warp(1000);
        bytes32 id = _openDefault();
        (address o, address p, address t, uint256 amt, uint64 replyBy, KnockBond.State s) = bond.knocks(id);
        assertEq(o, owner); assertEq(p, payer); assertEq(t, address(usdc));
        assertEq(amt, AMOUNT);
        assertEq(replyBy, 1000 + WINDOW);
        assertEq(uint8(s), uint8(KnockBond.State.Held));
        assertEq(usdc.balanceOf(address(bond)), AMOUNT);
    }

    function test_open_surplusIsStored() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        usdc.mint(bond.depositAddress(id), AMOUNT + 7);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        (,,, uint256 amt,,) = bond.knocks(id);
        assertEq(amt, AMOUNT + 7);
    }

    function test_open_tooLittleReverts() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        usdc.mint(bond.depositAddress(id), AMOUNT - 1);
        vm.expectRevert(KnockBond.ShortDeposit.selector);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
    }

    function test_open_twiceReverts() public {
        _openDefault();
        vm.expectRevert(KnockBond.BadState.selector);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
    }

    function test_open_zeroAmountOrAddressReverts() public {
        vm.expectRevert(KnockBond.ZeroAmount.selector);
        bond.open(owner, payer, address(usdc), 0, WINDOW, MSG, NONCE);
        vm.expectRevert(KnockBond.ZeroAddress.selector);
        bond.open(address(0), payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        vm.expectRevert(KnockBond.ZeroAddress.selector);
        bond.open(owner, address(0), address(usdc), AMOUNT, WINDOW, MSG, NONCE);
    }

    function test_open_noReturnTokenWorks() public {
        NoReturnToken t = new NoReturnToken();
        bytes32 id = _id(address(t), AMOUNT);
        t.mint(bond.depositAddress(id), AMOUNT);
        bond.open(owner, payer, address(t), AMOUNT, WINDOW, MSG, NONCE);
        assertEq(t.balanceOf(address(bond)), AMOUNT);
        assertEq(uint8(_state(id)), uint8(KnockBond.State.Held));
    }

    function test_feeToken_shortOpenReverts_refundShortSucceeds() public {
        FeeToken t = new FeeToken();
        bytes32 id = _id(address(t), AMOUNT);
        t.mint(bond.depositAddress(id), AMOUNT); // vault holds AMOUNT, but vault -> bond loses 1%
        vm.expectRevert(KnockBond.ShortDeposit.selector);
        bond.open(owner, payer, address(t), AMOUNT, WINDOW, MSG, NONCE);
        bond.refundShort(owner, payer, address(t), AMOUNT, WINDOW, MSG, NONCE);
        // 1,000,000 -> 990,000 reaches the bond -> 980,100 reaches the payer
        assertEq(t.balanceOf(payer), 980_100);
        assertEq(t.balanceOf(address(bond)), 0);
        assertEq(t.balanceOf(bond.depositAddress(id)), 0);
    }

    function test_feeToken_underpaidDeposit_refundShortReturnsIt() public {
        FeeToken t = new FeeToken();
        bytes32 id = _id(address(t), AMOUNT);
        t.mint(bond.depositAddress(id), AMOUNT / 2);
        bond.refundShort(owner, payer, address(t), AMOUNT, WINDOW, MSG, NONCE);
        // 500,000 -> 495,000 reaches the bond -> 490,050 reaches the payer
        assertEq(t.balanceOf(payer), 490_050);
        assertEq(t.balanceOf(bond.depositAddress(id)), 0);
    }

    function test_refundShort_refundsAndAgainOnTopUp() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        address dep = bond.depositAddress(id);
        usdc.mint(dep, 400);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        assertEq(usdc.balanceOf(payer), 400);
        usdc.mint(dep, 100);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        assertEq(usdc.balanceOf(payer), 500);
        assertEq(uint8(_state(id)), uint8(KnockBond.State.None));
        (uint64 r, uint64 j, uint64 e) = bond.recordOf(owner, payer);
        assertEq(r + j + e, 0);
    }

    function test_refundShort_revertsWhenEmptyOrFull() public {
        vm.expectRevert(KnockBond.NotShort.selector);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        usdc.mint(bond.depositAddress(_id(address(usdc), AMOUNT)), AMOUNT);
        vm.expectRevert(KnockBond.NotShort.selector);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
    }

    function test_refundShort_revertsOnHeldKnock() public {
        bytes32 id = _openDefault();
        usdc.mint(bond.depositAddress(id), 5);
        vm.expectRevert(KnockBond.BadState.selector);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
    }

    function test_open_afterRefundShortDeployedVault() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        address dep = bond.depositAddress(id);
        usdc.mint(dep, 10);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        assertGt(dep.code.length, 0);
        usdc.mint(dep, AMOUNT);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        assertEq(uint8(_state(id)), uint8(KnockBond.State.Held));
    }

    function test_rescue_returnsLateTokens_afterOpen() public {
        bytes32 id = _openDefault();
        usdc.mint(bond.depositAddress(id), 250);
        bond.rescue(id, address(usdc));
        assertEq(usdc.balanceOf(payer), 250);
        assertEq(usdc.balanceOf(address(bond)), AMOUNT); // held deposit untouched
    }

    function test_rescue_afterRefundShortThenOpen_returnsTopUp() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        address dep = bond.depositAddress(id);
        usdc.mint(dep, 10);
        bond.refundShort(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        usdc.mint(dep, AMOUNT);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
        usdc.mint(dep, 33);
        bond.rescue(id, address(usdc));
        assertEq(usdc.balanceOf(payer), 10 + 33);
    }

    function test_rescue_revertsOnNoneKnock() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        usdc.mint(bond.depositAddress(id), 5);
        vm.expectRevert(KnockBond.BadState.selector);
        bond.rescue(id, address(usdc));
    }

    function test_rescue_revertsWhenNothingLate() public {
        bytes32 id = _openDefault();
        vm.expectRevert(KnockBond.NothingToRescue.selector);
        bond.rescue(id, address(usdc));
    }

    function test_open_hugeReplyWindow_saturatesAndCanExpireNever_butOpens() public {
        uint64 w = type(uint64).max;
        bytes32 id = bond.knockIdOf(owner, payer, address(usdc), AMOUNT, w, MSG, NONCE);
        usdc.mint(bond.depositAddress(id), AMOUNT);
        bond.open(owner, payer, address(usdc), AMOUNT, w, MSG, NONCE);
        (,,,, uint64 replyBy, KnockBond.State s) = bond.knocks(id);
        assertEq(replyBy, type(uint64).max);
        assertEq(uint8(s), uint8(KnockBond.State.Held));
        vm.prank(owner);
        bond.reply(id, bytes32(0)); // the deposit can still leave
        assertEq(usdc.balanceOf(payer), AMOUNT);
    }

    function test_rescue_otherToken_returnsItToPayer() public {
        bytes32 id = _openDefault();
        MockERC20 other = new MockERC20("Other", "OTH", 18);
        other.mint(bond.depositAddress(id), 77);
        bond.rescue(id, address(other));
        assertEq(other.balanceOf(payer), 77);
        assertEq(usdc.balanceOf(address(bond)), AMOUNT);
    }

    function test_refundShort_zeroAmountReverts() public {
        vm.expectRevert(KnockBond.ZeroAmount.selector);
        bond.refundShort(owner, payer, address(usdc), 0, WINDOW, MSG, NONCE);
    }
}
