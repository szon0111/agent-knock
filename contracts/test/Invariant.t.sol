// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {KnockBond} from "../src/KnockBond.sol";
import {MockERC20} from "./mocks/Tokens.sol";

contract Handler is Test {
    KnockBond public bond;
    MockERC20 public usdc;
    address public owner = makeAddr("owner");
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
        window = uint64(bound(window, 0, 30 days));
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
