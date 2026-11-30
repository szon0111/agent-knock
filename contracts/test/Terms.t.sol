// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {KnockBond} from "../src/KnockBond.sol";

contract TermsTest is Base {
    uint256 internal constant DEADLINE = 1 days;

    function _termsSig(uint256 pk, address who, uint64 usd, uint64 win, bool active, uint256 nonce, uint256 deadline)
        internal view returns (bytes memory)
    {
        return _sign(pk, keccak256(abi.encode(bond.SET_TERMS_TYPEHASH(), who, usd, win, active, nonce, deadline)));
    }

    function _delegateSig(uint256 pk, address who, address d, uint256 nonce, uint256 deadline)
        internal view returns (bytes memory)
    {
        return _sign(pk, keccak256(abi.encode(bond.SET_DELEGATE_TYPEHASH(), who, d, nonce, deadline)));
    }

    function test_setTerms_changesOnlyCallersEntry() public {
        vm.prank(owner);
        bond.setTerms(100, 300, true);
        (uint64 usd, uint64 win, bool active) = bond.termsOf(owner);
        assertEq(usd, 100); assertEq(win, 300); assertTrue(active);
        (usd, win, active) = bond.termsOf(stranger);
        assertEq(usd, 0); assertEq(win, 0); assertFalse(active);
    }

    function test_setTerms_zeroAmountReverts() public {
        vm.prank(owner);
        vm.expectRevert(KnockBond.ZeroAmount.selector);
        bond.setTerms(0, 300, true);
    }

    function test_setDelegate_changesOnlyCallersEntry_andZeroRemoves() public {
        vm.prank(owner);
        bond.setDelegate(delegateAddr);
        assertEq(bond.delegateOf(owner), delegateAddr);
        assertEq(bond.delegateOf(stranger), address(0));
        vm.prank(owner);
        bond.setDelegate(address(0));
        assertEq(bond.delegateOf(owner), address(0));
    }

    function test_setTermsBySig_relayedByAnyone() public {
        bytes memory sig = _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE);
        vm.prank(stranger);
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
        (uint64 usd,,) = bond.termsOf(owner);
        assertEq(usd, 100);
        assertEq(bond.nonces(owner), 1);
        (usd,,) = bond.termsOf(stranger);
        assertEq(usd, 0);
    }

    function test_setTermsBySig_replayReverts() public {
        bytes memory sig = _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE);
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
        vm.expectRevert(KnockBond.BadSignature.selector);
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
    }

    function test_setTermsBySig_wrongSignerReverts() public {
        bytes memory sig = _termsSig(STRANGER_PK, owner, 100, 300, true, 0, DEADLINE);
        vm.expectRevert(KnockBond.BadSignature.selector);
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
    }

    function test_setTermsBySig_expiredReverts() public {
        bytes memory sig = _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE);
        vm.warp(DEADLINE + 1);
        vm.expectRevert(KnockBond.SignatureExpired.selector);
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
    }

    function test_setDelegateBySig_works_andChangesOnlySigner() public {
        bytes memory sig = _delegateSig(OWNER_PK, owner, delegateAddr, 0, DEADLINE);
        bond.setDelegateBySig(owner, delegateAddr, DEADLINE, sig);
        assertEq(bond.delegateOf(owner), delegateAddr);
        assertEq(bond.delegateOf(stranger), address(0));
        assertEq(bond.nonces(owner), 1);
    }

    function test_noncesShared_termsThenDelegate() public {
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE));
        bytes memory stale = _delegateSig(OWNER_PK, owner, delegateAddr, 0, DEADLINE);
        vm.expectRevert(KnockBond.BadSignature.selector);
        bond.setDelegateBySig(owner, delegateAddr, DEADLINE, stale);
        bond.setDelegateBySig(owner, delegateAddr, DEADLINE, _delegateSig(OWNER_PK, owner, delegateAddr, 1, DEADLINE));
        assertEq(bond.delegateOf(owner), delegateAddr);
    }

    function test_signatureForOtherContractRejected() public {
        KnockBond other = new KnockBond();
        bytes memory sig = _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE);
        vm.expectRevert(KnockBond.BadSignature.selector);
        other.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
    }

    function test_signatureForOtherChainRejected() public {
        bytes memory sig = _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE);
        vm.chainId(999);
        vm.expectRevert(KnockBond.BadSignature.selector);
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, sig);
    }

    function test_malformedSignaturesRevert() public {
        bytes memory sig = _termsSig(OWNER_PK, owner, 100, 300, true, 0, DEADLINE);
        bytes memory short64 = new bytes(64);
        for (uint256 i; i < 64; i++) short64[i] = sig[i];
        vm.expectRevert();
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, short64);
        vm.expectRevert();
        bond.setTermsBySig(owner, 100, 300, true, DEADLINE, "");
        assertEq(bond.nonces(owner), 0);
    }

    function test_setTerms_replyWindowBound() public {
        vm.startPrank(owner);
        bond.setTerms(100, 30 days, true);
        vm.expectRevert(KnockBond.ReplyWindowTooLong.selector);
        bond.setTerms(100, 30 days + 1, true);
        vm.expectRevert(KnockBond.ReplyWindowTooLong.selector);
        bond.setTerms(100, type(uint64).max, true);
        vm.stopPrank();
    }
}
