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

    uint64 public constant MAX_REPLY_WINDOW = 30 days;

    bytes32 public immutable vaultCodeHash = keccak256(type(Vault).creationCode);

    mapping(address => Terms) private _terms;
    mapping(address => address) public delegateOf;
    mapping(address => uint256) public nonces;
    mapping(bytes32 => Knock) public knocks;
    /// owner => payer => record. Keyed per inbox: replied and junked rise only by that owner's
    /// (or delegate's) signature, so a stranger cannot mark a sender as junk in another inbox.
    mapping(address => mapping(address => Record)) private _records;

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
    error ReplyWindowTooLong();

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

    function recordOf(address owner, address payer)
        external
        view
        returns (uint64 replied, uint64 junked, uint64 expired)
    {
        Record memory r = _records[owner][payer];
        return (r.replied, r.junked, r.expired);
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

    // ---------- deposits ----------

    function open(
        address owner,
        address payer,
        address token,
        uint256 amount,
        uint64 replyWindow,
        bytes32 messageHash,
        bytes32 nonce
    ) external nonReentrant returns (bytes32 knockId) {
        _checkParams(owner, payer, amount);
        knockId = knockIdOf(owner, payer, token, amount, replyWindow, messageHash, nonce);
        if (knocks[knockId].state != State.None) revert BadState();

        uint256 before = IERC20(token).balanceOf(address(this));
        _vault(knockId).sweep(IERC20(token), address(this));
        uint256 received = IERC20(token).balanceOf(address(this)) - before;
        if (received < amount) revert ShortDeposit();

        // Saturate instead of overflowing: an overflow would make open revert forever and
        // lock a full deposit, because refundShort refuses a full one.
        uint256 end = block.timestamp + replyWindow;
        uint64 replyBy = end > type(uint64).max ? type(uint64).max : uint64(end);
        knocks[knockId] = Knock(owner, payer, token, received, replyBy, State.Held);
        emit Opened(knockId, owner, payer, token, received, replyBy);
    }

    function refundShort(
        address owner,
        address payer,
        address token,
        uint256 amount,
        uint64 replyWindow,
        bytes32 messageHash,
        bytes32 nonce
    ) external nonReentrant {
        _checkParams(owner, payer, amount);
        bytes32 knockId = knockIdOf(owner, payer, token, amount, replyWindow, messageHash, nonce);
        if (knocks[knockId].state != State.None) revert BadState();

        // Measure what actually arrives, as open does, so a fee-on-transfer token
        // that would make open revert can still be refunded. A revert undoes the sweep.
        uint256 before = IERC20(token).balanceOf(address(this));
        _vault(knockId).sweep(IERC20(token), address(this));
        uint256 received = IERC20(token).balanceOf(address(this)) - before;
        if (received == 0 || received >= amount) revert NotShort();
        IERC20(token).safeTransfer(payer, received);
        emit RefundedShort(knockId, received);
    }

    /// Returns any token that reached the deposit address after open, including a token
    /// other than the knock's own. The held deposit is in KnockBond, not the vault.
    function rescue(bytes32 knockId, address token) external nonReentrant {
        Knock storage k = knocks[knockId];
        if (k.state == State.None) revert BadState();
        uint256 sent = _vault(knockId).sweep(IERC20(token), k.payer);
        if (sent == 0) revert NothingToRescue();
        emit Rescued(knockId, sent);
    }

    // ---------- outcomes ----------

    function reply(bytes32 knockId, bytes32 replyHash) external nonReentrant {
        Knock storage k = _live(knockId);
        _requireReplier(k.owner, msg.sender);
        _refund(knockId, k, replyHash, msg.sender);
    }

    function replyBySig(bytes32 knockId, bytes32 replyHash, bytes calldata signature) external nonReentrant {
        Knock storage k = _live(knockId);
        bytes32 structHash = keccak256(abi.encode(REPLY_TYPEHASH, knockId, replyHash));
        address signer = ECDSA.recover(_hashTypedDataV4(structHash), signature);
        _requireReplier(k.owner, signer);
        _refund(knockId, k, replyHash, signer);
    }

    function junkBySig(bytes32 knockId, bytes calldata signature) external nonReentrant {
        Knock storage k = _live(knockId);
        bytes32 structHash = keccak256(abi.encode(JUNK_TYPEHASH, knockId));
        if (ECDSA.recover(_hashTypedDataV4(structHash), signature) != k.owner) revert NotAuthorized();
        k.state = State.Forfeited;
        _records[k.owner][k.payer].junked++;
        IERC20(k.token).safeTransfer(k.owner, k.amount);
        emit Junked(knockId);
    }

    function expire(bytes32 knockId) external nonReentrant {
        Knock storage k = knocks[knockId];
        if (k.state != State.Held) revert BadState();
        if (block.timestamp <= k.replyBy) revert TooEarly();
        k.state = State.Refunded;
        _records[k.owner][k.payer].expired++;
        IERC20(k.token).safeTransfer(k.payer, k.amount);
        emit Expired(knockId);
    }

    // ---------- internal ----------

    function _live(bytes32 knockId) internal view returns (Knock storage k) {
        k = knocks[knockId];
        if (k.state != State.Held) revert BadState();
        if (block.timestamp > k.replyBy) revert WindowClosed();
    }

    function _requireReplier(address owner, address who) internal view {
        if (who == owner) return;
        address d = delegateOf[owner];
        if (d == address(0) || who != d) revert NotAuthorized();
    }

    function _refund(bytes32 knockId, Knock storage k, bytes32 replyHash, address by) internal {
        k.state = State.Refunded;
        _records[k.owner][k.payer].replied++;
        IERC20(k.token).safeTransfer(k.payer, k.amount);
        emit Replied(knockId, replyHash, by);
    }

    function _checkParams(address owner, address payer, uint256 amount) internal pure {
        if (owner == address(0) || payer == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
    }

    function _setTerms(address owner, uint64 amountUsd, uint64 replyWindow, bool active) internal {
        if (amountUsd == 0) revert ZeroAmount();
        if (replyWindow > MAX_REPLY_WINDOW) revert ReplyWindowTooLong();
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
