// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// One per knock, deployed by KnockBond with CREATE2 and the knock ID as salt.
contract Vault {
    using SafeERC20 for IERC20;

    address public immutable bond = msg.sender;

    error NotBond();

    function sweep(IERC20 token, address to) external returns (uint256 amount) {
        if (msg.sender != bond) revert NotBond();
        amount = token.balanceOf(address(this));
        if (amount > 0) token.safeTransfer(to, amount);
    }
}
