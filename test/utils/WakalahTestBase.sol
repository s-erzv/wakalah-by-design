// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {console2} from "forge-std/console2.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {IAccountExecute} from "account-abstraction/interfaces/IAccountExecute.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {EntryPointLib, ENTRYPOINT_0_9} from "kernel/test/utils/EntryPointLib.sol";
import {Kernel} from "kernel/src/Kernel.sol";
import {KernelUUPS} from "kernel/src/KernelUUPS.sol";
import {KernelImmutableECDSA} from "kernel/src/KernelImmutableECDSA.sol";
import {KernelFactory} from "kernel/src/KernelFactory.sol";
import {Install, Call} from "kernel/src/types/Structs.sol";
import {ECDSAValidator} from "plugins/validators/ECDSAValidator.sol";
import {ECDSASigner} from "plugins/signers/ECDSASigner.sol";

import {WakalahPolicy} from "../../src/WakalahPolicy.sol";
import {MockIDR} from "../../src/MockIDR.sol";

/// @notice Real EntryPoint v0.9 (canonical bytecode), real Kernel v4 and real signer modules. Nothing
///         under test is mocked. On a fork, the EntryPoint already deployed on that chain is used.
abstract contract WakalahTestBase is Test {
    bytes32 internal constant BATCH = bytes32(uint256(1) << 248);
    bytes32 internal constant GROCERIES = "groceries";
    bytes32 internal constant TRANSPORT = "transport";

    uint128 internal constant PER_TX = 100_000_00; // 100,000.00 mIDR
    uint128 internal constant TOTAL = 250_000_00;
    uint128 internal constant FEE = 1_000_00;
    uint32 internal constant MAX_PAYMENTS = 5;
    uint128 internal constant GAS_BUDGET = 0.05 ether;

    uint256 internal constant GAS_LIMIT_VERIFICATION = 1_000_000;
    uint256 internal constant GAS_LIMIT_CALL = 1_000_000;
    uint256 internal constant GAS_PRE_VERIFICATION = 100_000;
    uint256 internal constant GAS_PRICE = 1 gwei;
    uint256 internal constant MAX_OP_COST =
        (GAS_LIMIT_VERIFICATION + GAS_LIMIT_CALL + GAS_PRE_VERIFICATION) * GAS_PRICE;

    bytes4 internal constant MANDATE = 0xa11ce001;

    IEntryPoint internal ep;
    KernelFactory internal factory;
    ECDSAValidator internal rootValidator;
    ECDSASigner internal sessionSigner;
    WakalahPolicy internal policy;
    MockIDR internal idr;

    Kernel internal account;
    address internal muwakkil;
    uint256 internal muwakkilKey;
    address internal wakil; // session key
    uint256 internal wakilKey;
    address internal provider; // the wakil itself, which accepts the mandate
    address internal wakilTreasury;
    address internal bundler;
    address internal shop;
    address internal taxi;
    address internal stranger;

    function setUp() public virtual {
        ep = IEntryPoint(payable(ENTRYPOINT_0_9));
        if (address(ep).code.length == 0) EntryPointLib.deploy();
        assertGt(address(ep).code.length, 0, "EntryPoint missing");

        factory = new KernelFactory(new KernelUUPS(ep), new KernelImmutableECDSA(ep));
        rootValidator = new ECDSAValidator();
        sessionSigner = new ECDSASigner();
        policy = new WakalahPolicy(address(ep));
        idr = new MockIDR();

        (muwakkil, muwakkilKey) = makeAddrAndKey("wakalah.muwakkil");
        (wakil, wakilKey) = makeAddrAndKey("wakalah.wakil.session");
        provider = makeAddr("wakalah.wakil.provider");
        wakilTreasury = makeAddr("wakalah.wakil.treasury");
        bundler = makeAddr("wakalah.bundler");
        shop = makeAddr("wakalah.shop");
        taxi = makeAddr("wakalah.taxi");
        stranger = makeAddr("wakalah.stranger");
        vm.deal(bundler, 10 ether);

        account = _deployAccount();
        vm.deal(address(account), 1 ether);
        idr.mint(address(account), 1_000_000_00);
    }

    function _deployAccount() internal virtual returns (Kernel) {
        Install[] memory root = new Install[](1);
        root[0] = Install(1, address(rootValidator), abi.encodePacked(muwakkil), "");
        return factory.deploy(root, 0);
    }

    /*//////////////////////////////////////////////////////////////
                                MANDATE
    //////////////////////////////////////////////////////////////*/

    function _terms() internal view returns (WakalahPolicy.Terms memory t) {
        WakalahPolicy.Merchant[] memory merchants = new WakalahPolicy.Merchant[](2);
        merchants[0] = WakalahPolicy.Merchant(shop, GROCERIES);
        merchants[1] = WakalahPolicy.Merchant(taxi, TRANSPORT);
        t = WakalahPolicy.Terms({
            token: address(idr),
            wakil: provider,
            sessionKey: wakil,
            feeRecipient: wakilTreasury,
            feePerPayment: FEE,
            perTxLimit: PER_TX,
            totalLimit: TOTAL,
            maxPayments: MAX_PAYMENTS,
            validAfter: uint48(vm.getBlockTimestamp() - 1),
            validUntil: uint48(vm.getBlockTimestamp() + 7 days),
            gasBudget: GAS_BUDGET,
            merchants: merchants
        });
    }

    function _packages(bytes4 id, WakalahPolicy.Terms memory t) internal view returns (Install[] memory p) {
        p = new Install[](3);
        bytes32 paddedId = bytes32(id);
        p[0] = Install(5, address(policy), abi.encodePacked(paddedId, uint8(5), abi.encode(t)), abi.encodePacked(id));
        p[1] = Install(
            6,
            address(sessionSigner),
            abi.encodePacked(paddedId, t.sessionKey),
            abi.encodePacked(id, Kernel.execute.selector)
        );
        p[2] = Install(
            11,
            address(policy),
            abi.encodePacked(paddedId, uint8(11), abi.encode(address(sessionSigner))),
            abi.encodePacked(bytes1(0x01), _permissionVid(id))
        );
    }

    function _permissionVid(bytes4 id) internal pure returns (bytes21) {
        return bytes21(abi.encodePacked(bytes1(0x02), id, bytes16(0)));
    }

    function _installCall(Install[] memory p) internal pure returns (bytes memory) {
        return abi.encodeWithSignature("installModule((uint256,address,bytes,bytes)[])", p);
    }

    /// @dev EIP-712 digest the root key signs to authorise an install at account nonce 0.
    function _installDigest(Install[] memory p) internal view returns (bytes32) {
        bytes32[] memory hashes = new bytes32[](p.length);
        for (uint256 i; i < p.length; ++i) {
            hashes[i] = keccak256(
                abi.encode(
                    keccak256("Install(uint256 moduleType,address module,bytes moduleData,bytes internalData)"),
                    p[i].moduleType,
                    p[i].module,
                    keccak256(p[i].moduleData),
                    keccak256(p[i].internalData)
                )
            );
        }
        bytes32 typeHash = keccak256(
            "InstallPackages(uint256 nonce,Install[] packages)Install(uint256 moduleType,address module,bytes moduleData,bytes internalData)"
        );
        return _accountTypedData(
            keccak256(abi.encode(typeHash, uint256(0), keccak256(abi.encodePacked(hashes))))
        );
    }

    /// @dev EIP-712 hash under the account's own domain.
    function _accountTypedData(bytes32 structHash) internal view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Kernel"),
                keccak256("0.4.0"),
                block.chainid,
                address(account)
            )
        );
        return keccak256(abi.encodePacked(hex"1901", domain, structHash));
    }

    /// @dev Offer by the muwakkil, then acceptance by the wakil.
    function _grant(bytes4 id, WakalahPolicy.Terms memory t) internal {
        _offer(id, t);
        _accept(id);
    }

    function _offer(bytes4 id, WakalahPolicy.Terms memory t) internal {
        _mustSucceed(_rootOp(_installCall(_packages(id, t))));
    }

    function _accept(bytes4 id) internal {
        bytes32 termsHash = policy.getMandate(address(account), id).termsHash;
        vm.prank(provider);
        policy.accept(address(account), id, termsHash);
    }

    function _revokeCall(bytes4 id) internal view returns (bytes memory) {
        return _executeOne(address(policy), abi.encodeCall(policy.revoke, (bytes32(id))));
    }

    /*//////////////////////////////////////////////////////////////
                               ENCODING
    //////////////////////////////////////////////////////////////*/

    function _executeOne(address to, bytes memory data) internal pure returns (bytes memory) {
        return abi.encodeCall(Kernel.execute, (bytes32(0), abi.encodePacked(to, uint256(0), data)));
    }

    function _executeBatch(Call[] memory calls) internal pure returns (bytes memory) {
        return abi.encodeCall(Kernel.execute, (BATCH, abi.encode(calls)));
    }

    function _transfer(address to, uint256 amount) internal view returns (Call memory) {
        return Call(address(idr), 0, abi.encodeCall(IERC20.transfer, (to, amount)));
    }

    /// @dev The legitimate shape: payment leg, then ujrah leg.
    function _paymentCalls(address merchant, uint256 amount) internal view returns (Call[] memory calls) {
        calls = new Call[](2);
        calls[0] = _transfer(merchant, amount);
        calls[1] = _transfer(wakilTreasury, FEE);
    }

    function _wrap(bytes memory inner) internal pure returns (bytes memory) {
        return abi.encodePacked(IAccountExecute.executeUserOp.selector, inner);
    }

    /*//////////////////////////////////////////////////////////////
                               USER OPS
    //////////////////////////////////////////////////////////////*/

    function _op(uint192 nonceKey, bytes memory callData) internal view returns (PackedUserOperation memory op) {
        op.sender = address(account);
        op.nonce = ep.getNonce(address(account), nonceKey);
        op.callData = callData;
        op.accountGasLimits = bytes32((GAS_LIMIT_VERIFICATION << 128) | GAS_LIMIT_CALL);
        op.preVerificationGas = GAS_PRE_VERIFICATION;
        op.gasFees = bytes32((GAS_PRICE << 128) | GAS_PRICE);
    }

    function _sign(uint256 key, bytes32 hash) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, hash);
        return abi.encodePacked(r, s, v);
    }

    function _signSession(PackedUserOperation memory op, uint256 key)
        internal
        view
        returns (PackedUserOperation memory)
    {
        bytes[] memory sigs = new bytes[](2); // [policy (unused), signer]
        sigs[1] = _sign(key, ep.getUserOpHash(op));
        op.signature = abi.encode(sigs);
        return op;
    }

    function _rootOp(bytes memory callData) internal view returns (PackedUserOperation memory op) {
        op = _op(0, callData);
        op.signature = _sign(muwakkilKey, ep.getUserOpHash(op));
    }

    /// @param lane Kernel's 2-byte nonce key: lets one key have several UserOps in the same bundle.
    function _sessionNonceKey(bytes4 id, uint16 lane) internal pure returns (uint192) {
        return uint192(bytes24(abi.encodePacked(bytes1(0), bytes1(0x02), id, bytes16(0), lane)));
    }

    function _sessionOp(bytes4 id, uint16 lane, bytes memory callData)
        internal
        view
        returns (PackedUserOperation memory)
    {
        return _signSession(_op(_sessionNonceKey(id, lane), callData), wakilKey);
    }

    function _sessionOp(bytes memory callData) internal view returns (PackedUserOperation memory) {
        return _sessionOp(MANDATE, 0, callData);
    }

    function _payOp(address merchant, uint256 amount) internal view returns (PackedUserOperation memory) {
        return _sessionOp(_wrap(_executeBatch(_paymentCalls(merchant, amount))));
    }

    function _bundle(PackedUserOperation memory op) internal pure returns (PackedUserOperation[] memory ops) {
        ops = new PackedUserOperation[](1);
        ops[0] = op;
    }

    function _bundle(PackedUserOperation memory a, PackedUserOperation memory b)
        internal
        pure
        returns (PackedUserOperation[] memory ops)
    {
        ops = new PackedUserOperation[](2);
        ops[0] = a;
        ops[1] = b;
    }

    /*//////////////////////////////////////////////////////////////
                        SUBMISSION AND ASSERTIONS
    //////////////////////////////////////////////////////////////*/

    struct OpOutcome {
        bool success;
        bytes revertReason;
    }

    /// @dev Submits as an EOA bundler: EntryPoint v0.9 requires tx.origin == msg.sender.
    function _submit(PackedUserOperation[] memory ops) internal returns (bool accepted, bytes memory ret) {
        vm.prank(bundler, bundler);
        (accepted, ret) = address(ep).call(abi.encodeCall(ep.handleOps, (ops, payable(bundler))));
    }

    /// @dev Reads each UserOp's result from the EntryPoint's own events.
    function _outcomes(PackedUserOperation[] memory ops) internal returns (OpOutcome[] memory out) {
        out = new OpOutcome[](ops.length);
        vm.recordLogs();
        (bool accepted, bytes memory ret) = _submit(ops);
        if (!accepted) {
            console2.logBytes(ret);
            fail("bundle rejected in validation");
        }
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < ops.length; ++i) {
            bytes32 opHash = ep.getUserOpHash(ops[i]);
            bool found;
            for (uint256 j; j < logs.length; ++j) {
                if (logs[j].emitter != address(ep) || logs[j].topics.length < 2 || logs[j].topics[1] != opHash) {
                    continue;
                }
                if (logs[j].topics[0] == IEntryPoint.UserOperationEvent.selector) {
                    (, out[i].success,,) = abi.decode(logs[j].data, (uint256, bool, uint256, uint256));
                    found = true;
                } else if (logs[j].topics[0] == IEntryPoint.UserOperationRevertReason.selector) {
                    (, out[i].revertReason) = abi.decode(logs[j].data, (uint256, bytes));
                }
            }
            assertTrue(found, "no UserOperationEvent");
        }
    }

    function _mustSucceed(PackedUserOperation memory op) internal {
        OpOutcome memory o = _outcomes(_bundle(op))[0];
        if (!o.success) console2.logBytes(o.revertReason);
        assertTrue(o.success, "UserOp execution failed");
    }

    /// @dev Positive control: the payment lands and both legs move exactly the expected amounts.
    function _assertPays(address merchant, uint256 amount) internal {
        uint256 merchantBefore = idr.balanceOf(merchant);
        uint256 feeBefore = idr.balanceOf(wakilTreasury);
        uint256 accountBefore = idr.balanceOf(address(account));
        _mustSucceed(_payOp(merchant, amount));
        assertEq(idr.balanceOf(merchant) - merchantBefore, amount, "merchant delta");
        assertEq(idr.balanceOf(wakilTreasury) - feeBefore, FEE, "fee delta");
        assertEq(accountBefore - idr.balanceOf(address(account)), amount + FEE, "account delta");
    }

    /// @dev The exact revert bytes are compared, so a revert for any other cause fails the test.
    function _assertRejected(PackedUserOperation[] memory ops, bytes memory expected)
        internal
        returns (bytes memory ret)
    {
        uint256 balance = idr.balanceOf(address(account));
        bool accepted;
        (accepted, ret) = _submit(ops);
        assertFalse(accepted, "expected rejection, but the bundle was accepted");
        assertEq(ret, expected, "rejected for a different reason");
        assertEq(idr.balanceOf(address(account)), balance, "funds moved");
    }

    function _assertRejected(PackedUserOperation memory op, bytes memory reason) internal returns (bytes memory) {
        return _assertRejected(_bundle(op), _validationRevert(0, reason));
    }

    function _validationRevert(uint256 opIndex, bytes memory reason) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(IEntryPoint.FailedOpWithRevert.selector, opIndex, "AA23 reverted", reason);
    }

    function _failedOp(uint256 opIndex, string memory reason) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(IEntryPoint.FailedOp.selector, opIndex, reason);
    }

    /*//////////////////////////////////////////////////////////////
                               REPORTING
    //////////////////////////////////////////////////////////////*/

    /// @dev One machine-readable line per observed outcome. The results table is parsed from these lines
    ///      in the raw forge output, so it shows what happened, not what was expected.
    function _report(string memory id, string memory outcome, string memory phase, bytes memory revertData)
        internal
        pure
    {
        console2.log(string.concat("RESULT|", id, "|", outcome, "|", phase, "|", vm.toString(revertData)));
    }

    function _reportRejected(string memory id, bytes memory revertData) internal pure {
        _report(id, "rejected", "validation", revertData);
    }

    function _reportPassed(string memory id) internal pure {
        _report(id, "passed", "execution", "");
    }
}
