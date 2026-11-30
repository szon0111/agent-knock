// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// TEST DOUBLE. Not Permit2. Only Permit2's unordered-nonce bitmap, which is all the sender reads.
/// Tests place its runtime code at the canonical Permit2 address with anvil_setCode.
contract Permit2Double {
    mapping(address => mapping(uint256 => uint256)) public nonceBitmap;

    /// Marks a nonce used, the way Permit2 does when a signature is spent.
    function useNonce(address owner, uint256 nonce) external {
        nonceBitmap[owner][nonce >> 8] |= uint256(1) << (nonce & 0xff);
    }
}
