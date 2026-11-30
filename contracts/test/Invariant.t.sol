// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {KnockBond} from "../src/KnockBond.sol";
import {MockERC20} from "./mocks/Tokens.sol";

contract Handler is Test {
    KnockBond public bond;
    MockERC20 public usdc;
    uint256 internal constant OWNER_PK = 0xA11CE;
    address public owner = vm.addr(OWNER_PK);
    address public payer = makeAddr("payer");

    bytes32[] public ids;
    uint256 public heldSum;
    uint256 public donated;
    uint256 private _nonce;

    constructor(KnockBond b, MockERC20 t) {
        bond = b;
        usdc = t;
    }

    function openKnock(uint256 amount, uint64 window, uint256 extra) external {
        amount = bound(amount, 1, 1e15);
        window = uint64(bound(window, 0, type(uint64).max));
        extra = bound(extra, 0, 1e12);
        bytes32 nonce = bytes32(++_nonce);
        bytes32 id = bond.knockIdOf(owner, payer, address(usdc), amount, window, keccak256("m"), nonce);
        usdc.mint(bond.depositAddress(id), amount + extra);
        bond.open(owner, payer, address(usdc), amount, window, keccak256("m"), nonce);
        ids.push(id);
        heldSum += amount + extra;
    }

    function replyKnock(uint256 i) external {
        if (ids.length == 0) return;
        bytes32 id = ids[i % ids.length];
        (,,, uint256 amt, uint64 replyBy, KnockBond.State s) = bond.knocks(id);
        if (s != KnockBond.State.Held || block.timestamp > replyBy) return;
        vm.prank(owner);
        bond.reply(id, bytes32(0));
        heldSum -= amt;
    }

    function expireKnock(uint256 i) external {
        if (ids.length == 0) return;
        bytes32 id = ids[i % ids.length];
        (,,, uint256 amt, uint64 replyBy, KnockBond.State s) = bond.knocks(id);
        if (s != KnockBond.State.Held) return;
        if (block.timestamp <= replyBy) vm.warp(uint256(replyBy) + 1);
        bond.expire(id);
        heldSum -= amt;
    }

    function junkKnock(uint256 i) external {
        if (ids.length == 0) return;
        bytes32 id = ids[i % ids.length];
        (,,, uint256 amt, uint64 replyBy, KnockBond.State s) = bond.knocks(id);
        if (s != KnockBond.State.Held || block.timestamp > replyBy) return;
        bytes32 digest = bond.hashTypedData(keccak256(abi.encode(bond.JUNK_TYPEHASH(), id)));
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(OWNER_PK, digest);
        bond.junkBySig(id, abi.encodePacked(r, sg, v));
        heldSum -= amt;
    }

    function replyBySigKnock(uint256 i) external {
        if (ids.length == 0) return;
        bytes32 id = ids[i % ids.length];
        (,,, uint256 amt, uint64 replyBy, KnockBond.State s) = bond.knocks(id);
        if (s != KnockBond.State.Held || block.timestamp > replyBy) return;
        bytes32 digest = bond.hashTypedData(keccak256(abi.encode(bond.REPLY_TYPEHASH(), id, bytes32(0))));
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(OWNER_PK, digest);
        bond.replyBySig(id, bytes32(0), abi.encodePacked(r, sg, v));
        heldSum -= amt;
    }

    /// A short deposit to a fresh knock, refunded. Must not change KnockBond's balance.
    function shortDeposit(uint256 amount, uint256 paid) external {
        amount = bound(amount, 2, 1e15);
        paid = bound(paid, 1, amount - 1);
        bytes32 nonce = bytes32(++_nonce);
        bytes32 id = bond.knockIdOf(owner, payer, address(usdc), amount, 60, keccak256("m"), nonce);
        usdc.mint(bond.depositAddress(id), paid);
        bond.refundShort(owner, payer, address(usdc), amount, 60, keccak256("m"), nonce);
    }

    /// A late payment to an opened knock, rescued. Must not change KnockBond's balance.
    function lateTopUp(uint256 i, uint256 v) external {
        if (ids.length == 0) return;
        bytes32 id = ids[i % ids.length];
        v = bound(v, 1, 1e12);
        usdc.mint(bond.depositAddress(id), v);
        bond.rescue(id, address(usdc));
    }

    function donate(uint256 v) external {
        v = bound(v, 0, 1e12);
        usdc.mint(address(bond), v);
        donated += v;
    }
}

contract InvariantTest is Test {
    KnockBond internal bond;
    MockERC20 internal usdc;
    Handler internal handler;

    function setUp() public {
        bond = new KnockBond();
        usdc = new MockERC20("USD Coin", "USDC", 6);
        handler = new Handler(bond, usdc);
        targetContract(address(handler));
    }

    function invariant_balanceEqualsHeldPlusDonations() public view {
        assertEq(usdc.balanceOf(address(bond)), handler.heldSum() + handler.donated());
    }

    function invariant_balanceAtLeastHeld() public view {
        assertGe(usdc.balanceOf(address(bond)), handler.heldSum());
    }
}
