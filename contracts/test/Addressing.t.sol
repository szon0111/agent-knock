// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {Vault} from "../src/Vault.sol";
import {MockERC20} from "./mocks/Tokens.sol";

contract AddressingTest is Base {
    function test_knockIdOf_matchesAbiEncode() public view {
        bytes32 expected = keccak256(abi.encode(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE));
        assertEq(_id(address(usdc), AMOUNT), expected);
    }

    function test_depositAddress_isCreate2OfVault() public view {
        bytes32 id = _id(address(usdc), AMOUNT);
        address expected = vm.computeCreate2Address(id, keccak256(type(Vault).creationCode), address(bond));
        assertEq(bond.depositAddress(id), expected);
    }

    function test_anyChangedTerm_givesDifferentAddressWithNoFunds() public {
        bytes32 id = _id(address(usdc), AMOUNT);
        usdc.mint(bond.depositAddress(id), AMOUNT);
        bytes32[6] memory others = [
            bond.knockIdOf(stranger, payer, address(usdc), AMOUNT, WINDOW, MSG, NONCE),
            bond.knockIdOf(owner, stranger, address(usdc), AMOUNT, WINDOW, MSG, NONCE),
            bond.knockIdOf(owner, payer, address(0xBEEF), AMOUNT, WINDOW, MSG, NONCE),
            bond.knockIdOf(owner, payer, address(usdc), AMOUNT + 1, WINDOW, MSG, NONCE),
            bond.knockIdOf(owner, payer, address(usdc), AMOUNT, WINDOW + 1, MSG, NONCE),
            bond.knockIdOf(owner, payer, address(usdc), AMOUNT, WINDOW, keccak256("other"), NONCE)
        ];
        for (uint256 i; i < others.length; i++) {
            address a = bond.depositAddress(others[i]);
            assertTrue(a != bond.depositAddress(id));
            assertEq(usdc.balanceOf(a), 0);
        }
        bytes32 otherNonce = bond.knockIdOf(owner, payer, address(usdc), AMOUNT, WINDOW, MSG, bytes32(uint256(2)));
        assertEq(usdc.balanceOf(bond.depositAddress(otherNonce)), 0);
    }

    function test_vaultSweep_onlyBond() public {
        Vault v = new Vault(); // bond = this test contract
        MockERC20 t = new MockERC20("T", "T", 6);
        t.mint(address(v), 5);
        vm.prank(stranger);
        vm.expectRevert(Vault.NotBond.selector);
        v.sweep(t, stranger);
        assertEq(v.sweep(t, stranger), 5);
        assertEq(t.balanceOf(stranger), 5);
    }
}
