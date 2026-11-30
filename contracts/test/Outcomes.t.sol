// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {KnockBond} from "../src/KnockBond.sol";
import {NoReturnToken} from "./mocks/Tokens.sol";

contract OutcomesTest is Base {
    bytes32 internal constant RH = keccak256("thanks");

    function _replySig(uint256 pk, bytes32 id) internal view returns (bytes memory) {
        return _sign(pk, keccak256(abi.encode(bond.REPLY_TYPEHASH(), id, RH)));
    }

    function _junkSig(uint256 pk, bytes32 id) internal view returns (bytes memory) {
        return _sign(pk, keccak256(abi.encode(bond.JUNK_TYPEHASH(), id)));
    }

    function _state(bytes32 id) internal view returns (KnockBond.State s) {
        (,,,,, s) = bond.knocks(id);
    }

    function _replyBy(bytes32 id) internal view returns (uint64 r) {
        (,,,, r,) = bond.knocks(id);
    }

    function test_reply_byOwner_refunds() public {
        bytes32 id = _openDefault();
        vm.prank(owner);
        bond.reply(id, RH);
        assertEq(usdc.balanceOf(payer), AMOUNT);
        assertEq(uint8(_state(id)), uint8(KnockBond.State.Refunded));
        (uint64 r,,) = bond.recordOf(owner, payer);
        assertEq(r, 1);
    }

    function test_reply_byDelegate_refunds() public {
        vm.prank(owner);
        bond.setDelegate(delegateAddr);
        bytes32 id = _openDefault();
        vm.prank(delegateAddr);
        bond.reply(id, RH);
        assertEq(usdc.balanceOf(payer), AMOUNT);
    }

    function test_reply_byOthers_reverts() public {
        bytes32 id = _openDefault();
        vm.prank(stranger);
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.reply(id, RH);
    }

    function test_replyBySig_ownerOrDelegateOnly() public {
        vm.prank(owner);
        bond.setDelegate(delegateAddr);
        bytes32 id = _openDefault();
        bytes memory strangerSig = _replySig(STRANGER_PK, id);
        bytes memory delegateSig = _replySig(DELEGATE_PK, id);
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.replyBySig(id, RH, strangerSig);
        vm.prank(stranger);
        bond.replyBySig(id, RH, delegateSig);
        assertEq(usdc.balanceOf(payer), AMOUNT);
    }

    function test_replyBySig_byOwner() public {
        bytes32 id = _openDefault();
        bond.replyBySig(id, RH, _replySig(OWNER_PK, id));
        assertEq(uint8(_state(id)), uint8(KnockBond.State.Refunded));
    }

    function test_replyBySig_removedDelegateRejected() public {
        vm.prank(owner);
        bond.setDelegate(delegateAddr);
        bytes32 id = _openDefault();
        bytes memory sig = _replySig(DELEGATE_PK, id);
        vm.prank(owner);
        bond.setDelegate(address(0));
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.replyBySig(id, RH, sig);
    }

    function test_junkBySig_ownerOnly_paysOwner() public {
        vm.prank(owner);
        bond.setDelegate(delegateAddr);
        bytes32 id = _openDefault();
        bytes memory delegateSig = _junkSig(DELEGATE_PK, id);
        bytes memory ownerSig = _junkSig(OWNER_PK, id);
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.junkBySig(id, delegateSig);
        bond.junkBySig(id, ownerSig);
        assertEq(usdc.balanceOf(owner), AMOUNT);
        assertEq(uint8(_state(id)), uint8(KnockBond.State.Forfeited));
        (, uint64 j,) = bond.recordOf(owner, payer);
        assertEq(j, 1);
    }

    function test_signatureForOtherKnockRejected() public {
        bytes32 id = _openDefault();
        bytes32 other = keccak256("other knock");
        bytes memory sig = _junkSig(OWNER_PK, other);
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.junkBySig(id, sig);
    }

    function test_signatureForOtherChainRejected() public {
        bytes32 id = _openDefault();
        bytes memory sig = _junkSig(OWNER_PK, id);
        vm.chainId(999);
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.junkBySig(id, sig);
    }

    function test_signatureForOtherContractRejected() public {
        KnockBond other = new KnockBond();
        bytes32 id = _openDefault();
        // a signature made for `other`'s domain
        bytes32 digest = other.hashTypedData(keccak256(abi.encode(bond.JUNK_TYPEHASH(), id)));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER_PK, digest);
        vm.expectRevert(KnockBond.NotAuthorized.selector);
        bond.junkBySig(id, abi.encodePacked(r, s, v));
    }

    function test_atReplyBy_replyAndJunkWork_expireReverts() public {
        bytes32 id = _openDefault();
        vm.warp(_replyBy(id));
        vm.expectRevert(KnockBond.TooEarly.selector);
        bond.expire(id);
        vm.prank(owner);
        bond.reply(id, RH);

        bytes32 nonce2 = bytes32(uint256(2));
        bytes32 id2 = bond.knockIdOf(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, nonce2);
        usdc.mint(bond.depositAddress(id2), AMOUNT);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, nonce2);
        vm.warp(_replyBy(id2));
        bond.junkBySig(id2, _junkSig(OWNER_PK, id2));
        assertEq(uint8(_state(id2)), uint8(KnockBond.State.Forfeited));
    }

    function test_afterReplyBy_replyAndJunkRevert_expireRefunds() public {
        bytes32 id = _openDefault();
        bytes memory junkSig = _junkSig(OWNER_PK, id);
        vm.warp(_replyBy(id) + 1);
        vm.prank(owner);
        vm.expectRevert(KnockBond.WindowClosed.selector);
        bond.reply(id, RH);
        vm.expectRevert(KnockBond.WindowClosed.selector);
        bond.junkBySig(id, junkSig);
        vm.prank(stranger);
        bond.expire(id);
        assertEq(usdc.balanceOf(payer), AMOUNT);
        (,, uint64 e) = bond.recordOf(owner, payer);
        assertEq(e, 1);
    }

    function test_noOutcomeRunsTwice() public {
        bytes32 id = _openDefault();
        bytes memory replySig = _replySig(OWNER_PK, id);
        bytes memory junkSig = _junkSig(OWNER_PK, id);
        vm.prank(owner);
        bond.reply(id, RH);
        vm.prank(owner);
        vm.expectRevert(KnockBond.BadState.selector);
        bond.reply(id, RH);
        vm.expectRevert(KnockBond.BadState.selector);
        bond.replyBySig(id, RH, replySig);
        vm.expectRevert(KnockBond.BadState.selector);
        bond.junkBySig(id, junkSig);
        vm.warp(_replyBy(id) + 1);
        vm.expectRevert(KnockBond.BadState.selector);
        bond.expire(id);
    }

    function test_outcomesOnUnknownKnockRevert() public {
        bytes32 id = keccak256("nope");
        vm.expectRevert(KnockBond.BadState.selector);
        bond.reply(id, RH);
        vm.expectRevert(KnockBond.BadState.selector);
        bond.expire(id);
    }

    function test_noReturnToken_payoutsWork() public {
        NoReturnToken t = new NoReturnToken();
        bytes32 id = _id(address(t), AMOUNT);
        t.mint(bond.depositAddress(id), AMOUNT);
        bond.open(owner, payer, address(t), AMOUNT, WINDOW, MSG, NONCE);
        bond.junkBySig(id, _junkSig(OWNER_PK, id));
        assertEq(t.balanceOf(owner), AMOUNT);
    }

    function test_payoutUsesStoredAmount_notDonations() public {
        bytes32 id = _openDefault();
        usdc.mint(address(bond), 999); // donation straight to KnockBond
        vm.prank(owner);
        bond.reply(id, RH);
        assertEq(usdc.balanceOf(payer), AMOUNT);
        assertEq(usdc.balanceOf(address(bond)), 999);
    }

    function test_eachOutcomeRaisesTheRightCounter() public {
        // replied
        bytes32 a = _openDefault();
        vm.prank(owner);
        bond.reply(a, RH);
        // junked
        bytes32 n2 = bytes32(uint256(2));
        bytes32 b = bond.knockIdOf(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, n2);
        usdc.mint(bond.depositAddress(b), AMOUNT);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, n2);
        bond.junkBySig(b, _junkSig(OWNER_PK, b));
        // expired
        bytes32 n3 = bytes32(uint256(3));
        bytes32 c = bond.knockIdOf(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, n3);
        usdc.mint(bond.depositAddress(c), AMOUNT);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, n3);
        vm.warp(_replyBy(c) + 1);
        bond.expire(c);

        (uint64 r, uint64 j, uint64 e) = bond.recordOf(owner, payer);
        assertEq(r, 1); assertEq(j, 1); assertEq(e, 1);
    }

    function test_recordIsPerOwner_strangerCannotJunkSenderInOtherInbox() public {
        // A stranger makes a knock naming itself as owner and our payer as payer, then junks it.
        bytes32 n = bytes32(uint256(9));
        bytes32 id = bond.knockIdOf(stranger, payer, address(usdc), 1, WINDOW, MSG, n);
        usdc.mint(bond.depositAddress(id), 1);
        bond.open(stranger, payer, address(usdc), 1, WINDOW, MSG, n);
        bytes memory sig = _sign(STRANGER_PK, keccak256(abi.encode(bond.JUNK_TYPEHASH(), id)));
        bond.junkBySig(id, sig);

        (, uint64 jOwner,) = bond.recordOf(owner, payer);
        (, uint64 jStranger,) = bond.recordOf(stranger, payer);
        assertEq(jOwner, 0);
        assertEq(jStranger, 1);
    }
}
