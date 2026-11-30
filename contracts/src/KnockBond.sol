// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Vault} from "./Vault.sol";

contract KnockBond is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum State { None, Held, Refunded, Forfeited }

    struct Terms { uint64 amountUsd; uint64 replyWindow; bool active; }
    struct Knock { address owner; address payer; address token; uint256 amount; uint64 replyBy; State state; }
    struct Record { uint64 replied; uint64 junked; uint64 expired; }

    bytes32 public constant SET_TERMS_TYPEHASH = keccak256(
        "SetTerms(address owner,uint64 amountUsd,uint64 replyWindow,bool active,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant SET_DELEGATE_TYPEHASH =
        keccak256("SetDelegate(address owner,address delegate,uint256 nonce,uint256 deadline)");
    bytes32 public constant REPLY_TYPEHASH = keccak256("Reply(bytes32 knockId,bytes32 replyHash)");
    bytes32 public constant JUNK_TYPEHASH = keccak256("Junk(bytes32 knockId)");

    bytes32 public immutable vaultCodeHash = keccak256(type(Vault).creationCode);

    mapping(address => Terms) private _terms;
    mapping(address => address) public delegateOf;
    mapping(address => uint256) public nonces;
    mapping(bytes32 => Knock) public knocks;
    mapping(address => Record) private _records;

    event TermsSet(address indexed owner, uint64 amountUsd, uint64 replyWindow, bool active);
    event DelegateSet(address indexed owner, address delegate);
    event Opened(bytes32 indexed knockId, address indexed owner, address indexed payer, address token, uint256 amount, uint64 replyBy);
    event Replied(bytes32 indexed knockId, bytes32 replyHash, address by);
    event Junked(bytes32 indexed knockId);
    event Expired(bytes32 indexed knockId);
    event Rescued(bytes32 indexed knockId, uint256 amount);
    event RefundedShort(bytes32 indexed knockId, uint256 amount);

    error ZeroAmount();
    error ZeroAddress();
    error SignatureExpired();
    error BadSignature();
    error BadState();
    error ShortDeposit();
    error NotShort();
    error NotAuthorized();
    error WindowClosed();
    error TooEarly();
    error NothingToRescue();

    constructor() EIP712("KnockBond", "1") {}

    // ---------- views ----------

    function knockIdOf(
        address owner,
        address payer,
        address token,
        uint256 amount,
        uint64 replyWindow,
        bytes32 messageHash,
        bytes32 nonce
    ) public pure returns (bytes32) {
        return keccak256(abi.encode(owner, payer, token, amount, replyWindow, messageHash, nonce));
    }

    function depositAddress(bytes32 knockId) public view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), knockId, vaultCodeHash)))));
    }

    /// The EIP-712 digest for a struct hash under this contract's domain. For clients and tests.
    function hashTypedData(bytes32 structHash) external view returns (bytes32) {
        return _hashTypedDataV4(structHash);
    }

    function termsOf(address owner) external view returns (uint64 amountUsd, uint64 replyWindow, bool active) {
        Terms memory t = _terms[owner];
        return (t.amountUsd, t.replyWindow, t.active);
    }

    // ---------- terms and delegates ----------

    function setTerms(uint64 amountUsd, uint64 replyWindow, bool active) external {
        _setTerms(msg.sender, amountUsd, replyWindow, active);
    }

    function setDelegate(address delegate) external {
        _setDelegate(msg.sender, delegate);
    }

    function setTermsBySig(
        address owner,
        uint64 amountUsd,
        uint64 replyWindow,
        bool active,
        uint256 deadline,
        bytes calldata signature
    ) external {
        if (block.timestamp > deadline) revert SignatureExpired();
        bytes32 structHash =
            keccak256(abi.encode(SET_TERMS_TYPEHASH, owner, amountUsd, replyWindow, active, nonces[owner], deadline));
        if (ECDSA.recover(_hashTypedDataV4(structHash), signature) != owner) revert BadSignature();
        nonces[owner]++;
        _setTerms(owner, amountUsd, replyWindow, active);
    }

    function setDelegateBySig(address owner, address delegate, uint256 deadline, bytes calldata signature) external {
        if (block.timestamp > deadline) revert SignatureExpired();
        bytes32 structHash = keccak256(abi.encode(SET_DELEGATE_TYPEHASH, owner, delegate, nonces[owner], deadline));
        if (ECDSA.recover(_hashTypedDataV4(structHash), signature) != owner) revert BadSignature();
        nonces[owner]++;
        _setDelegate(owner, delegate);
    }

    // ---------- internal ----------

    function _setTerms(address owner, uint64 amountUsd, uint64 replyWindow, bool active) internal {
        if (amountUsd == 0) revert ZeroAmount();
        _terms[owner] = Terms(amountUsd, replyWindow, active);
        emit TermsSet(owner, amountUsd, replyWindow, active);
    }

    function _setDelegate(address owner, address delegate) internal {
        delegateOf[owner] = delegate;
        emit DelegateSet(owner, delegate);
    }

    function _vault(bytes32 knockId) internal returns (Vault) {
        address a = depositAddress(knockId);
        if (a.code.length == 0) new Vault{salt: knockId}();
        return Vault(a);
    }
}
