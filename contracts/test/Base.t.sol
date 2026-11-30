// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {KnockBond} from "../src/KnockBond.sol";
import {MockERC20} from "./mocks/Tokens.sol";

abstract contract Base is Test {
    KnockBond internal bond;
    MockERC20 internal usdc;

    uint256 internal constant OWNER_PK = 0xA11CE;
    uint256 internal constant DELEGATE_PK = 0xDE1E6;
    uint256 internal constant STRANGER_PK = 0xBAD;
    address internal owner;
    address internal delegateAddr;
    address internal stranger;
    address internal payer = makeAddr("payer");

    uint64 internal constant WINDOW = 300;
    uint256 internal constant AMOUNT = 1_000_000;
    bytes32 internal constant MSG = keccak256("hello");
    bytes32 internal constant NONCE = bytes32(uint256(1));

    function setUp() public virtual {
        bond = new KnockBond();
        usdc = new MockERC20("USD Coin", "USDC", 6);
        owner = vm.addr(OWNER_PK);
        delegateAddr = vm.addr(DELEGATE_PK);
        stranger = vm.addr(STRANGER_PK);
    }

    function _id(address token, uint256 amount) internal view returns (bytes32) {
        return bond.knockIdOf(owner, payer, token, amount, WINDOW, MSG, NONCE);
    }

    function _openDefault() internal returns (bytes32 id) {
        id = _id(address(usdc), AMOUNT);
        usdc.mint(bond.depositAddress(id), AMOUNT);
        bond.open(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE);
    }

    function _sign(uint256 pk, bytes32 structHash) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, bond.hashTypedData(structHash));
        return abi.encodePacked(r, s, v);
    }
}
