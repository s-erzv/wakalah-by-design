// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {IAccountExecute} from "account-abstraction/interfaces/IAccountExecute.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibERC7579} from "solady/accounts/LibERC7579.sol";
import {IPolicy, IScopedExecutionHook} from "kernel/src/interfaces/IERC7579Modules.sol";
import {IERC7579Account} from "kernel/src/interfaces/IERC7579Account.sol";

interface IECDSASigner {
    function signer(bytes32 id, address wallet) external view returns (address);
}

interface IEntryPointUserOpHash {
    function getCurrentUserOpHash() external view returns (bytes32);
}

/// @title WakalahPolicy
/// @notice Enforces the terms of a wakalah mandate on a Kernel v4 session key.
///         Research prototype, unaudited, testnet only.
/// @dev One contract, two Kernel module roles:
///        - policy (type 5): checks the UserOp during validation and consumes the budget;
///        - validation-scoped execution hook (type 11): re-checks revocation and emits the audit event.
///
///      A session UserOp is accepted in exactly one shape:
///        executeUserOp ++ execute(BATCH_DEFAULT, [transfer(merchant, amount), transfer(feeRecipient, fee)])
///      The second call is absent when the agreed fee is zero.
///
///      ERC-7562: every mapping has the account as its innermost key, so all slots read or written
///      during validation are "associated storage" of the sender. No banned opcode is used: the time
///      window is returned to the EntryPoint rather than compared with block.timestamp.
///
///      `msg.sender` is the smart account in every state-changing function except `accept`. State is
///      keyed by it, so calling this contract directly can only affect the caller's own mandates.
///      `accept` is called by the wakil and can only turn an offer addressed to that wakil into a mandate.
contract WakalahPolicy is IPolicy, IScopedExecutionHook {
    /*//////////////////////////////////////////////////////////////
                                  TYPES
    //////////////////////////////////////////////////////////////*/

    enum Status {
        None,
        Granted, // policy installed, execution hook not bound yet: unusable
        Offered, // offer (ijab) complete, waiting for the wakil's acceptance (qabul): unusable
        Active,
        Revoked // terminal: a mandate id is never reused
    }

    struct Merchant {
        address account;
        bytes32 category;
    }

    /// @notice Terms agreed at grant time. They cannot be edited afterwards.
    struct Terms {
        address token;
        address wakil; // the provider that accepts the mandate; never the session key its AI agent uses
        address sessionKey;
        address feeRecipient; // must be zero when feePerPayment is zero
        uint128 feePerPayment; // flat ujrah charged on every payment
        uint128 perTxLimit; // cap on a single payment, excluding ujrah
        uint128 totalLimit; // cap on everything leaving the account in tokens, including ujrah
        uint32 maxPayments; // bounds total ujrah and the splitting of payments
        uint48 validAfter;
        uint48 validUntil;
        uint128 gasBudget; // wei; worst-case cost of UserOps whose gas is paid by the account
        Merchant[] merchants;
    }

    struct Mandate {
        address token;
        Status status;
        uint48 validAfter;
        uint32 maxPayments;
        address sessionKey;
        uint48 validUntil;
        uint32 paymentCount; // authorised in validation, including payments that later failed
        address feeRecipient;
        uint128 feePerPayment;
        uint128 perTxLimit;
        uint128 totalLimit;
        uint128 spent; // authorised in validation, including payments that later failed
        uint128 gasBudget;
        uint128 gasCommitted;
        address wakil;
        bytes32 termsHash;
    }

    /*//////////////////////////////////////////////////////////////
                                 EVENTS
    //////////////////////////////////////////////////////////////*/

    event MandateGranted(
        address indexed account, bytes32 indexed mandateId, address indexed sessionKey, bytes32 termsHash, Terms terms
    );
    /// @notice The offer is complete and can be accepted.
    event MandateOffered(address indexed account, bytes32 indexed mandateId, address indexed wakil, bytes32 termsHash);
    /// @notice The wakil accepted exactly these terms. From here on the session key can pay.
    event MandateAccepted(address indexed account, bytes32 indexed mandateId, address indexed wakil, bytes32 termsHash);
    event MandateRevoked(address indexed account, bytes32 indexed mandateId, address indexed sessionKey);
    /// @notice Emitted in the execution phase, so it is rolled back if the payment fails.
    /// @dev Audit rule: accept this event only if `userOpHash` matches a successful UserOperationEvent in
    ///      the same transaction whose nonce carries `mandateId`. The account's own root key can call
    ///      preCheck directly and emit this event without a payment, but then the hash belongs to a root
    ///      UserOp, or is zero.
    event MandatePayment(
        address indexed account,
        bytes32 indexed mandateId,
        address indexed merchant,
        address sessionKey,
        bytes32 category,
        address token,
        uint256 amount,
        address feeRecipient,
        uint256 fee,
        bytes32 userOpHash
    );

    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/

    // Grant
    error InvalidModuleData();
    error MandateAlreadyExists(bytes32 mandateId);
    error InvalidTerms(string reason);
    error SessionKeyMismatch(address expected, address actual);
    error UnknownSigner(address signerModule);

    // Acceptance (R8)
    error MandateNotOffered(bytes32 mandateId, Status status);
    error NotWakil(address expected, address actual);
    error TermsMismatch(bytes32 expected, bytes32 actual);

    // Lifecycle (R5)
    error MandateNotActive(bytes32 mandateId, Status status);

    // Shape of the operation (R1, R6 and bypass paths)
    error ValidationModeNotAllowed(bytes1 mode);
    error AccountFunctionNotAllowed(bytes4 outer, bytes4 inner);
    error ExecutionModeNotAllowed(bytes32 mode);
    error UnexpectedCallCount(uint256 expected, uint256 actual);
    error TargetNotAllowed(address target);
    error NativeValueNotAllowed(uint256 value);
    error TokenFunctionNotAllowed(bytes4 selector);
    error MalformedTransfer();

    // Terms
    error MerchantNotAllowed(address recipient); // R1
    error ZeroAmount();
    error PerTxLimitExceeded(uint256 amount, uint256 limit); // R2
    error TotalLimitExceeded(uint256 requested, uint256 remaining); // R2
    error PaymentCountExceeded(uint256 limit); // R2, R4
    error GasBudgetExceeded(uint256 requested, uint256 remaining); // R2
    error FeeMismatch(address expectedRecipient, uint256 expectedFee, address actualRecipient, uint256 actualFee); // R4

    /*//////////////////////////////////////////////////////////////
                               CONSTANTS
    //////////////////////////////////////////////////////////////*/

    uint256 internal constant MODULE_TYPE_POLICY = 5;
    uint256 internal constant MODULE_TYPE_SIGNER = 6;
    uint256 internal constant MODULE_TYPE_EXECUTION_HOOK = 11;
    uint256 internal constant POLICY_SUCCESS = 0;
    uint256 internal constant POLICY_FAILED = 1;

    /// @dev Call type batch (0x01), exec type default (0x00), everything else zero.
    bytes32 internal constant BATCH_DEFAULT = bytes32(uint256(1) << 248);
    /// @dev EntryPoint v0.9 reads validity values with this bit set as block numbers.
    uint48 internal constant BLOCK_NUMBER_MODE_BIT = 0x800000000000;

    /*//////////////////////////////////////////////////////////////
                                STORAGE
    //////////////////////////////////////////////////////////////*/

    IEntryPointUserOpHash public immutable ENTRY_POINT;

    mapping(bytes32 mandateId => mapping(address account => Mandate)) internal _mandates;
    mapping(bytes32 mandateId => mapping(address merchant => mapping(address account => bytes32))) internal _categories;

    /// @param entryPoint EntryPoint v0.9 or later: earlier versions have no getCurrentUserOpHash().
    constructor(address entryPoint) {
        ENTRY_POINT = IEntryPointUserOpHash(entryPoint);
    }

    /*//////////////////////////////////////////////////////////////
                        OFFER, ACCEPT AND REVOKE
    //////////////////////////////////////////////////////////////*/

    /// @param data `bytes32 mandateId ++ uint8 moduleType ++ payload`.
    ///        Policy payload: abi.encode(Terms). Hook payload: abi.encode(address signerModule).
    /// @dev Kernel turns a revert here into ModuleInstallFailed, which aborts the whole grant.
    function onInstall(bytes calldata data) external payable {
        (bytes32 id, uint8 moduleType) = _parseHeader(data);
        if (moduleType == MODULE_TYPE_POLICY) {
            _grant(id, abi.decode(data[33:], (Terms)));
        } else if (moduleType == MODULE_TYPE_EXECUTION_HOOK) {
            _offer(id, abi.decode(data[33:], (address)));
        } else {
            revert InvalidModuleData();
        }
    }

    /// @notice Removing either role from Kernel ends the mandate.
    function onUninstall(bytes calldata data) external payable {
        (bytes32 id,) = _parseHeader(data);
        Status status = _mandates[id][msg.sender].status;
        if (status == Status.Granted || status == Status.Offered || status == Status.Active) _revoke(id);
    }

    /// @notice The wakil's acceptance (qabul). Until it is given, every payment is refused.
    /// @dev Called by the wakil's own address. The session key cannot accept for the wakil, because the
    ///      two addresses must differ. Whether the caller has legal capacity is not visible here.
    /// @param termsHash Hash from MandateOffered, so that the wakil states which terms it agrees to.
    function accept(address account, bytes32 mandateId, bytes32 termsHash) external {
        Mandate storage m = _mandates[mandateId][account];
        if (m.status != Status.Offered) revert MandateNotOffered(mandateId, m.status);
        if (msg.sender != m.wakil) revert NotWakil(m.wakil, msg.sender);
        if (termsHash != m.termsHash) revert TermsMismatch(m.termsHash, termsHash);
        m.status = Status.Active;
        emit MandateAccepted(account, mandateId, msg.sender, termsHash);
    }

    /// @notice Ends a mandate at once, or withdraws an offer. Called by the account, on the muwakkil's
    ///         instruction.
    /// @dev The session key cannot reach this function: its calls may only target the token.
    function revoke(bytes32 mandateId) external {
        Status status = _mandates[mandateId][msg.sender].status;
        if (status != Status.Granted && status != Status.Offered && status != Status.Active) {
            revert MandateNotActive(mandateId, status);
        }
        _revoke(mandateId);
    }

    function _parseHeader(bytes calldata data) internal pure returns (bytes32 id, uint8 moduleType) {
        if (data.length < 33) revert InvalidModuleData();
        id = bytes32(data[0:32]);
        moduleType = uint8(data[32]);
        // Kernel passes the 4-byte permission id left-aligned; any other id could never be used.
        if (id == bytes32(0) || id != bytes32(bytes4(id))) revert InvalidModuleData();
    }

    function _grant(bytes32 id, Terms memory t) internal {
        Mandate storage m = _mandates[id][msg.sender];
        if (m.status != Status.None) revert MandateAlreadyExists(id);

        if (t.token == address(0) || t.token == msg.sender || t.token == address(this)) revert InvalidTerms("token");
        if (t.sessionKey == address(0)) revert InvalidTerms("sessionKey");
        if (t.wakil == address(0) || t.wakil == msg.sender || t.wakil == t.sessionKey) revert InvalidTerms("wakil");
        if (t.perTxLimit == 0 || t.totalLimit < t.perTxLimit) revert InvalidTerms("limits");
        if (t.maxPayments == 0) revert InvalidTerms("maxPayments");
        // validUntil == 0 means "never expires" to the EntryPoint, so it is refused.
        if (t.validUntil <= t.validAfter || t.validUntil >= BLOCK_NUMBER_MODE_BIT) revert InvalidTerms("validity");
        if ((t.feePerPayment == 0) != (t.feeRecipient == address(0))) revert InvalidTerms("fee");
        if (t.feeRecipient == msg.sender) revert InvalidTerms("feeRecipient");
        if (t.merchants.length == 0) revert InvalidTerms("merchants");

        for (uint256 i; i < t.merchants.length; ++i) {
            Merchant memory merchant = t.merchants[i];
            if (merchant.account == address(0) || merchant.account == msg.sender || merchant.category == bytes32(0)) {
                revert InvalidTerms("merchant");
            }
            // Otherwise extra ujrah could be paid out as if it were a purchase.
            if (merchant.account == t.feeRecipient) revert InvalidTerms("merchant is feeRecipient");
            // The wakil may not buy from itself with the muwakkil's money.
            if (merchant.account == t.wakil) revert InvalidTerms("merchant is wakil");
            if (_categories[id][merchant.account][msg.sender] != bytes32(0)) revert InvalidTerms("duplicate merchant");
            _categories[id][merchant.account][msg.sender] = merchant.category;
        }

        m.token = t.token;
        m.status = Status.Granted;
        m.validAfter = t.validAfter;
        m.maxPayments = t.maxPayments;
        m.sessionKey = t.sessionKey;
        m.validUntil = t.validUntil;
        m.feeRecipient = t.feeRecipient;
        m.feePerPayment = t.feePerPayment;
        m.perTxLimit = t.perTxLimit;
        m.totalLimit = t.totalLimit;
        m.gasBudget = t.gasBudget;
        m.wakil = t.wakil;
        m.termsHash = keccak256(abi.encode(t));

        emit MandateGranted(msg.sender, id, t.sessionKey, m.termsHash, t);
    }

    /// @dev Runs after the signer is installed. It ties the key named in the mandate, and therefore in
    ///      every audit event, to the key Kernel actually verifies.
    function _offer(bytes32 id, address signerModule) internal {
        Mandate storage m = _mandates[id][msg.sender];
        if (m.status != Status.Granted) revert MandateNotActive(id, m.status);
        bytes memory context = abi.encodePacked(bytes4(id));
        if (!IERC7579Account(msg.sender).isModuleInstalled(MODULE_TYPE_SIGNER, signerModule, context)) {
            revert UnknownSigner(signerModule);
        }
        address actual = IECDSASigner(signerModule).signer(id, msg.sender);
        if (actual != m.sessionKey) revert SessionKeyMismatch(m.sessionKey, actual);
        m.status = Status.Offered;
        emit MandateOffered(msg.sender, id, m.wakil, m.termsHash);
    }

    function _revoke(bytes32 id) internal {
        Mandate storage m = _mandates[id][msg.sender];
        m.status = Status.Revoked;
        emit MandateRevoked(msg.sender, id, m.sessionKey);
    }

    /*//////////////////////////////////////////////////////////////
                            VALIDATION PHASE
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPolicy
    /// @dev Budget is consumed here, not in execution. The EntryPoint validates every UserOp of a
    ///      bundle before executing any, so counters written later would let a bundle overspend.
    function checkUserOpPolicy(bytes32 id, PackedUserOperation calldata userOp) external payable returns (uint256) {
        Mandate storage m = _mandates[id][msg.sender];
        if (m.status != Status.Active) revert MandateNotActive(id, m.status);

        // Highest nonce byte is Kernel's validation mode: refuse enable mode and replayable hashes.
        bytes1 validationMode = bytes1(bytes32(userOp.nonce));
        if (validationMode != 0) revert ValidationModeNotAllowed(validationMode);

        bytes calldata callData = userOp.callData;
        if (callData.length < 8 || bytes4(callData[0:4]) != IAccountExecute.executeUserOp.selector) {
            revert AccountFunctionNotAllowed(bytes4(callData), bytes4(0));
        }
        (address merchant, uint256 amount) = _decodePayment(m, callData[4:]);

        if (_categories[id][merchant][msg.sender] == bytes32(0)) revert MerchantNotAllowed(merchant);
        if (amount == 0) revert ZeroAmount();
        if (amount > m.perTxLimit) revert PerTxLimitExceeded(amount, m.perTxLimit);

        if (m.paymentCount >= m.maxPayments) revert PaymentCountExceeded(m.maxPayments);
        ++m.paymentCount;

        // amount <= perTxLimit fits in uint128, so this sum cannot overflow uint256.
        uint256 outflow = amount + m.feePerPayment;
        uint256 remaining = m.totalLimit - m.spent;
        if (outflow > remaining) revert TotalLimitExceeded(outflow, remaining);
        // forge-lint: disable-next-line(unsafe-typecast)
        m.spent += uint128(outflow);

        if (userOp.paymasterAndData.length == 0) _consumeGasBudget(m, userOp);

        return (uint256(m.validAfter) << 208) | (uint256(m.validUntil) << 160) | POLICY_SUCCESS;
    }

    /// @inheritdoc IPolicy
    /// @dev A mandate covers payments only. ERC-1271 signatures could authorise permits or orders
    ///      that bypass every check above, so they are always refused.
    function checkSignaturePolicy(bytes32, address, bytes32, bytes calldata) external pure returns (uint256) {
        return POLICY_FAILED;
    }

    /// @dev Bounds what the account can pay for gas. A wakil may act as its own bundler, so an
    ///      inflated gas price would otherwise move ETH from the account to the wakil.
    function _consumeGasBudget(Mandate storage m, PackedUserOperation calldata userOp) internal {
        uint256 gasLimits = uint256(userOp.accountGasLimits);
        uint256 maxFeePerGas = uint128(uint256(userOp.gasFees));
        uint256 maxCost = ((gasLimits >> 128) + uint128(gasLimits) + userOp.preVerificationGas) * maxFeePerGas;
        uint256 remaining = m.gasBudget - m.gasCommitted;
        if (maxCost > remaining) revert GasBudgetExceeded(maxCost, remaining);
        // forge-lint: disable-next-line(unsafe-typecast)
        m.gasCommitted += uint128(maxCost);
    }

    /// @dev Decodes with the same library Kernel executes with, so both read the same calls.
    /// @param inner Calldata that Kernel will run on itself.
    function _decodePayment(Mandate storage m, bytes calldata inner)
        internal
        view
        returns (address merchant, uint256 amount)
    {
        if (bytes4(inner) != IERC7579Account.execute.selector) {
            revert AccountFunctionNotAllowed(IAccountExecute.executeUserOp.selector, bytes4(inner));
        }
        (bytes32 mode, bytes calldata executionData) = _decodeExecute(inner[4:]);
        if (mode != BATCH_DEFAULT) revert ExecutionModeNotAllowed(mode);

        bytes32[] calldata pointers = LibERC7579.decodeBatch(executionData);
        uint256 fee = m.feePerPayment;
        uint256 expectedCalls = fee == 0 ? 1 : 2;
        if (pointers.length != expectedCalls) revert UnexpectedCallCount(expectedCalls, pointers.length);

        address token = m.token;
        (merchant, amount) = _decodeTransfer(token, pointers, 0);
        if (fee != 0) {
            (address recipient, uint256 paid) = _decodeTransfer(token, pointers, 1);
            if (recipient != m.feeRecipient || paid != fee) revert FeeMismatch(m.feeRecipient, fee, recipient, paid);
        }
    }

    function _decodeExecute(bytes calldata args) internal pure returns (bytes32 mode, bytes calldata executionData) {
        // Not abi.decode: that would copy to memory, and the batch decoder needs calldata.
        if (args.length < 96) revert MalformedTransfer();
        mode = bytes32(args[0:32]);
        // Require the canonical offset, so there is a single reading of where the data starts.
        if (uint256(bytes32(args[32:64])) != 64) revert MalformedTransfer();
        uint256 length = uint256(bytes32(args[64:96]));
        if (length > args.length - 96) revert MalformedTransfer();
        executionData = args[96:96 + length];
    }

    function _decodeTransfer(address token, bytes32[] calldata pointers, uint256 i)
        internal
        pure
        returns (address recipient, uint256 amount)
    {
        (address target, uint256 value, bytes calldata data) = LibERC7579.getExecution(pointers, i);
        if (target != token) revert TargetNotAllowed(target);
        if (value != 0) revert NativeValueNotAllowed(value);
        if (bytes4(data) != IERC20.transfer.selector) revert TokenFunctionNotAllowed(bytes4(data));
        if (data.length != 68) revert MalformedTransfer();
        uint256 rawRecipient = uint256(bytes32(data[4:36]));
        if (rawRecipient >> 160 != 0) revert MalformedTransfer();
        // forge-lint: disable-next-line(unsafe-typecast)
        recipient = address(uint160(rawRecipient));
        amount = uint256(bytes32(data[36:68]));
    }

    /*//////////////////////////////////////////////////////////////
                            EXECUTION PHASE
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IScopedExecutionHook
    /// @dev Kernel does not re-check authority at execution (TOB-KERNEL-3 in its README). Without this
    ///      check, a payment validated in the same bundle as a revocation would still go through.
    /// @param id Layout: 0x01 (validation scope) ++ 0x02 (permission) ++ bytes4 mandate id ++ zeros.
    function preCheck(bytes32 id, address, uint256, bytes calldata data) external payable returns (bytes memory) {
        bytes32 mandateId = bytes32(bytes4(id << 16));
        Mandate storage m = _mandates[mandateId][msg.sender];
        if (m.status != Status.Active) revert MandateNotActive(mandateId, m.status);

        (address merchant, uint256 amount) = _decodePayment(m, data);
        emit MandatePayment(
            msg.sender,
            mandateId,
            merchant,
            m.sessionKey,
            _categories[mandateId][merchant][msg.sender],
            m.token,
            amount,
            m.feeRecipient,
            m.feePerPayment,
            ENTRY_POINT.getCurrentUserOpHash()
        );
        return "";
    }

    /// @inheritdoc IScopedExecutionHook
    function postCheck(bytes32, bytes calldata) external payable {}

    /*//////////////////////////////////////////////////////////////
                                 VIEWS
    //////////////////////////////////////////////////////////////*/

    function getMandate(address account, bytes32 mandateId) external view returns (Mandate memory) {
        return _mandates[mandateId][account];
    }

    /// @return Category of a merchant under a mandate; zero if the merchant is not allowed.
    function categoryOf(address account, bytes32 mandateId, address merchant) external view returns (bytes32) {
        return _categories[mandateId][merchant][account];
    }

    function isModuleType(uint256 moduleTypeId) external pure returns (bool) {
        return moduleTypeId == MODULE_TYPE_POLICY || moduleTypeId == MODULE_TYPE_EXECUTION_HOOK;
    }

    /// @dev State is per mandate, not per account, so there is no single answer to give here.
    function isInitialized(address) external pure returns (bool) {
        return false;
    }
}
