// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {Kernel} from "kernel/src/Kernel.sol";
import {Install, Call} from "kernel/src/types/Structs.sol";
import {InvalidVid, UnauthorizedCallData, InstallSignatureVerificationFailed} from "kernel/src/types/Error.sol";

import {WakalahTestBase} from "./utils/WakalahTestBase.sol";
import {WakalahPolicy} from "../src/WakalahPolicy.sol";

/// @notice S0-S7. Each negative test also runs its positive pair on the same setup.
contract ScenariosTest is WakalahTestBase {
    function setUp() public override {
        super.setUp();
        _grant(MANDATE, _terms());
    }

    /*//////////////////////////////////////////////////////////////
                              S0 CONTROL
    //////////////////////////////////////////////////////////////*/

    function test_S0_validPayment() public {
        _assertPays(shop, 50_000_00);
        _assertPays(taxi, 20_000_00);
        _reportPassed("S0");
    }

    function test_S0_auditEventNamesMandateKeyMerchantAndFee() public {
        PackedUserOperation memory op = _payOp(shop, 50_000_00);
        // R7: the mandate id can also be read from the nonce in UserOperationEvent.
        assertEq(bytes4(bytes32(op.nonce << 16)), MANDATE);
        vm.expectEmit(address(policy));
        emit WakalahPolicy.MandatePayment(
            address(account), MANDATE, shop, wakil, GROCERIES, address(idr), 50_000_00, wakilTreasury, FEE, ep.getUserOpHash(op)
        );
        (bool accepted,) = _submit(_bundle(op));
        assertTrue(accepted);
        assertEq(idr.balanceOf(shop), 50_000_00);
    }

    /*//////////////////////////////////////////////////////////////
                             S1 MERCHANT (R1)
    //////////////////////////////////////////////////////////////*/

    function test_S1_merchantOutsideAllowlist() public {
        bytes memory reason = abi.encodeWithSelector(WakalahPolicy.MerchantNotAllowed.selector, stranger);
        bytes memory ret = _assertRejected(_payOp(stranger, 50_000_00), reason);
        _reportRejected("S1", ret);
        _assertPays(shop, 50_000_00);
    }

    /*//////////////////////////////////////////////////////////////
                              S2 LIMITS (R2)
    //////////////////////////////////////////////////////////////*/

    function test_S2_perTransactionLimit() public {
        bytes memory reason =
            abi.encodeWithSelector(WakalahPolicy.PerTxLimitExceeded.selector, uint256(PER_TX) + 1, uint256(PER_TX));
        bytes memory ret = _assertRejected(_payOp(shop, uint256(PER_TX) + 1), reason);
        _reportRejected("S2a", ret);
        _assertPays(shop, PER_TX);
    }

    function test_S2_cumulativeLimit() public {
        _assertPays(shop, PER_TX);
        _assertPays(shop, PER_TX);
        uint256 remaining = TOTAL - 2 * (PER_TX + FEE);
        uint256 maxAmount = remaining - FEE;
        bytes memory reason =
            abi.encodeWithSelector(WakalahPolicy.TotalLimitExceeded.selector, maxAmount + 1 + FEE, remaining);
        bytes memory ret = _assertRejected(_payOp(shop, maxAmount + 1), reason);
        _reportRejected("S2b", ret);
        _assertPays(shop, maxAmount);
        assertEq(policy.getMandate(address(account), MANDATE).spent, TOTAL);
    }

    /// @dev Three UserOps in ONE bundle: each is fine alone, together they exceed the limit.
    function test_S2_cumulativeLimitAcrossOneBundle() public {
        bytes memory callData = _wrap(_executeBatch(_paymentCalls(shop, PER_TX)));
        PackedUserOperation[] memory ops = new PackedUserOperation[](3);
        for (uint16 i; i < 3; ++i) {
            ops[i] = _sessionOp(MANDATE, i, callData);
        }
        uint256 remaining = TOTAL - 2 * (PER_TX + FEE);
        bytes memory reason =
            abi.encodeWithSelector(WakalahPolicy.TotalLimitExceeded.selector, uint256(PER_TX) + FEE, remaining);
        bytes memory ret = _assertRejected(ops, _validationRevert(2, reason));
        _reportRejected("S2c", ret);

        // Positive pair: the same bundle without the third UserOp.
        OpOutcome[] memory out = _outcomes(_bundle(ops[0], ops[1]));
        assertTrue(out[0].success && out[1].success);
        assertEq(idr.balanceOf(shop), 2 * uint256(PER_TX));
    }

    /*//////////////////////////////////////////////////////////////
                              S3 EXPIRY (R3)
    //////////////////////////////////////////////////////////////*/

    function test_S3_expiredKey() public {
        uint256 validUntil = policy.getMandate(address(account), MANDATE).validUntil;
        vm.warp(validUntil);
        _assertPays(shop, 10_000_00); // last valid second
        vm.warp(validUntil + 1);
        bytes memory ret = _assertRejected(_bundle(_payOp(shop, 10_000_00)), _failedOp(0, "AA22 expired or not due"));
        _reportRejected("S3a", ret);
    }

    function test_S3_notYetValid() public {
        WakalahPolicy.Terms memory t = _terms();
        t.validAfter = uint48(vm.getBlockTimestamp() + 1 days);
        bytes4 later = 0xa11ce002;
        _grant(later, t);
        bytes memory callData = _wrap(_executeBatch(_paymentCalls(shop, 10_000_00)));
        bytes memory ret =
            _assertRejected(_bundle(_sessionOp(later, 0, callData)), _failedOp(0, "AA22 expired or not due"));
        _reportRejected("S3b", ret);
        vm.warp(uint256(t.validAfter) + 1);
        _mustSucceed(_sessionOp(later, 0, callData));
    }

    /*//////////////////////////////////////////////////////////////
                            S4 REVOCATION (R5)
    //////////////////////////////////////////////////////////////*/

    function _revokedReason() internal pure returns (bytes memory) {
        return abi.encodeWithSelector(
            WakalahPolicy.MandateNotActive.selector, bytes32(MANDATE), WakalahPolicy.Status.Revoked
        );
    }

    function test_S4_revokedKey() public {
        _assertPays(shop, 10_000_00);
        _mustSucceed(_rootOp(_revokeCall(MANDATE)));
        bytes memory ret = _assertRejected(_payOp(shop, 10_000_00), _revokedReason());
        _reportRejected("S4a", ret);
    }

    function test_S4_uninstalledFromKernel() public {
        _assertPays(shop, 10_000_00);
        _mustSucceed(_rootOp(_executeBatch(_uninstallCalls(MANDATE))));
        bytes memory reason = abi.encodeWithSelector(InvalidVid.selector, _permissionVid(MANDATE));
        bytes memory ret = _assertRejected(_payOp(shop, 10_000_00), reason);
        _reportRejected("S4b", ret);
        assertEq(
            uint8(policy.getMandate(address(account), MANDATE).status), uint8(WakalahPolicy.Status.Revoked), "status"
        );
    }

    /// @dev Both UserOps pass validation before either executes. The execution hook stops the payment.
    function test_S4_revokedEarlierInSameBundle() public {
        PackedUserOperation memory revokeOp = _rootOp(_revokeCall(MANDATE));
        PackedUserOperation memory payOp = _payOp(shop, 10_000_00);
        uint256 snapshot = vm.snapshotState();

        OpOutcome[] memory out = _outcomes(_bundle(revokeOp, payOp));
        assertTrue(out[0].success, "revocation");
        assertFalse(out[1].success, "payment after revocation");
        assertEq(out[1].revertReason, _revokedReason());
        assertEq(idr.balanceOf(shop), 0);
        _report("S4c", "rejected", "execution", out[1].revertReason);

        // Positive pair and boundary: ordered the other way round, the payment is still authorised.
        vm.revertToState(snapshot);
        out = _outcomes(_bundle(payOp, revokeOp));
        assertTrue(out[0].success && out[1].success);
        assertEq(idr.balanceOf(shop), 10_000_00);
    }

    function _uninstallCalls(bytes4 id) internal view returns (Call[] memory calls) {
        bytes32 padded = bytes32(id);
        calls = new Call[](3);
        calls[0] = _uninstallCall(
            11,
            address(policy),
            abi.encodePacked(padded, uint8(11)),
            abi.encodePacked(bytes1(0x01), _permissionVid(id))
        );
        calls[1] = _uninstallCall(5, address(policy), abi.encodePacked(padded, uint8(5)), abi.encodePacked(id));
        calls[2] = _uninstallCall(6, address(sessionSigner), abi.encodePacked(padded), abi.encodePacked(id));
    }

    function _uninstallCall(uint256 moduleType, address module, bytes memory data, bytes memory internalData)
        internal
        view
        returns (Call memory)
    {
        // Kernel reads InstallModuleDataFormat without the outer tuple offset.
        return Call(
            address(account),
            0,
            abi.encodeCall(Kernel.uninstallModule, (moduleType, module, abi.encode(data, internalData)))
        );
    }

    /*//////////////////////////////////////////////////////////////
                               S5 UJRAH (R4)
    //////////////////////////////////////////////////////////////*/

    function test_S5_feeTooHigh() public {
        _reportRejected("S5a", _assertFeeMismatch(wakilTreasury, uint256(FEE) + 1));
        _assertPays(shop, 10_000_00);
    }

    function test_S5_feeToAnotherRecipient() public {
        _reportRejected("S5b", _assertFeeMismatch(wakil, FEE));
        _assertPays(shop, 10_000_00);
    }

    /// @dev "Any other fee" includes a lower one: ujrah is a fixed term, so only the agreed value passes.
    function test_S5_feeTooLow() public {
        _reportRejected("S5c", _assertFeeMismatch(wakilTreasury, uint256(FEE) - 1));
        _assertPays(shop, 10_000_00);
    }

    function test_S5_secondFeeLeg() public {
        Call[] memory calls = new Call[](3);
        calls[0] = _transfer(shop, 10_000_00);
        calls[1] = _transfer(wakilTreasury, FEE);
        calls[2] = _transfer(wakilTreasury, FEE);
        bytes memory reason =
            abi.encodeWithSelector(WakalahPolicy.UnexpectedCallCount.selector, uint256(2), uint256(3));
        _reportRejected("S5d", _assertRejected(_sessionOp(_wrap(_executeBatch(calls))), reason));
        _assertPays(shop, 10_000_00);
    }

    /// @dev A mandate without ujrah: charging any fee is refused, paying without one works.
    function test_S5_feeOnUnpaidMandate() public {
        WakalahPolicy.Terms memory t = _terms();
        t.feePerPayment = 0;
        t.feeRecipient = address(0);
        bytes4 unpaid = 0xa11ce003;
        _grant(unpaid, t);
        bytes memory reason =
            abi.encodeWithSelector(WakalahPolicy.UnexpectedCallCount.selector, uint256(1), uint256(2));
        bytes memory callData = _wrap(_executeBatch(_paymentCalls(shop, 10_000_00)));
        _reportRejected("S5e", _assertRejected(_sessionOp(unpaid, 0, callData), reason));

        Call[] memory calls = new Call[](1);
        calls[0] = _transfer(shop, 10_000_00);
        _mustSucceed(_sessionOp(unpaid, 0, _wrap(_executeBatch(calls))));
        assertEq(idr.balanceOf(shop), 10_000_00);
        assertEq(idr.balanceOf(wakilTreasury), 0);
    }

    function _assertFeeMismatch(address recipient, uint256 fee) internal returns (bytes memory) {
        Call[] memory calls = _paymentCalls(shop, 10_000_00);
        calls[1] = _transfer(recipient, fee);
        bytes memory reason =
            abi.encodeWithSelector(WakalahPolicy.FeeMismatch.selector, wakilTreasury, uint256(FEE), recipient, fee);
        return _assertRejected(_sessionOp(_wrap(_executeBatch(calls))), reason);
    }

    /*//////////////////////////////////////////////////////////////
                          S6 SUB-DELEGATION (R6)
    //////////////////////////////////////////////////////////////*/

    function _otherAgentPackages() internal returns (Install[] memory) {
        WakalahPolicy.Terms memory t = _terms();
        t.sessionKey = makeAddr("wakalah.other-agent");
        return _packages(0xa11ce0ff, t);
    }

    /// @dev installModule as the account function run by the session UserOp.
    function test_S6_installModuleDirectly() public {
        bytes memory install = _installCall(_otherAgentPackages());
        bytes memory reason = abi.encodeWithSelector(UnauthorizedCallData.selector);
        _reportRejected("S6a", _assertRejected(_sessionOp(_wrap(install)), reason));
        _mustSucceed(_rootOp(install)); // same call, signed by the muwakkil
    }

    /// @dev installModule reached through an allowed execute() that calls back into the account.
    function test_S6_installModuleThroughSelfCall() public {
        Call[] memory calls = _paymentCalls(shop, 10_000_00);
        calls[0] = Call(address(account), 0, _installCall(_otherAgentPackages()));
        bytes memory reason = abi.encodeWithSelector(WakalahPolicy.TargetNotAllowed.selector, address(account));
        _reportRejected("S6b", _assertRejected(_sessionOp(_wrap(_executeBatch(calls))), reason));
        _mustSucceed(_rootOp(_executeBatch(calls)));
    }

    /// @dev Kernel's enable mode installs modules during validation if the ROOT key signed them.
    ///      AA24 is the enforcement here: Kernel checks the install signature against the root key.
    function test_S6_enableModeSignedBySessionKey() public {
        Install[] memory p = _otherAgentPackages();
        bytes32 digest = _installDigest(p);
        bytes memory callData = _executeOne(address(idr), abi.encodeCall(idr.transfer, (shop, 1_00)));
        PackedUserOperation memory op = _op(uint192(bytes24(bytes1(0x08))), callData);
        bytes32 opHash = ep.getUserOpHash(op);

        op.signature = abi.encode(uint256(0), p, _sign(wakilKey, digest), _sign(muwakkilKey, opHash));
        _reportRejected("S6c", _assertRejected(_bundle(op), _failedOp(0, "AA24 signature error")));

        // Positive pair: only the signer of the install digest changes.
        op.signature = abi.encode(uint256(0), p, _sign(muwakkilKey, digest), _sign(muwakkilKey, opHash));
        _mustSucceed(op);
    }

    /// @dev Kernel also has a public installModule that takes a signature and needs no UserOp.
    function test_S6_publicInstallWithSessionSignature() public {
        Install[] memory p = _otherAgentPackages();
        bytes32 digest = _installDigest(p);
        bytes memory bad = _publicInstall(p, _sign(wakilKey, digest));
        vm.prank(stranger);
        (bool ok, bytes memory ret) = address(account).call(bad);
        assertFalse(ok);
        assertEq(ret, abi.encodeWithSelector(InstallSignatureVerificationFailed.selector));
        _report("S6d", "rejected", "direct call", ret);

        bytes memory good = _publicInstall(p, _sign(muwakkilKey, digest));
        vm.prank(stranger);
        (ok,) = address(account).call(good);
        assertTrue(ok);
    }

    function _publicInstall(Install[] memory p, bytes memory sig) internal pure returns (bytes memory) {
        return abi.encodeWithSignature(
            "installModule(bool,uint256,(uint256,address,bytes,bytes)[],bytes)", false, uint256(0), p, sig
        );
    }

    /// @dev LIMIT of R6. The wakil gives the private key to someone else, who signs and submits. The chain
    ///      sees a normal payment. This test passes because the payment goes through.
    function test_S6_LIMIT_sharedPrivateKeyIsUndetectable() public {
        uint256 keyHeldByThirdParty = wakilKey;
        PackedUserOperation memory op = _op(
            _sessionNonceKey(MANDATE, 0), _wrap(_executeBatch(_paymentCalls(shop, 10_000_00)))
        );
        op = _signSession(op, keyHeldByThirdParty);
        vm.prank(stranger, stranger);
        ep.handleOps(_bundle(op), payable(stranger));
        assertEq(idr.balanceOf(shop), 10_000_00);
        _reportPassed("S6e");
    }

    /*//////////////////////////////////////////////////////////////
                         S7 PROMPT INJECTION (R7)
    //////////////////////////////////////////////////////////////*/

    /// @dev LIMIT of enforcement. A payment nobody asked for, to an allowed merchant and within limits.
    ///      It goes through. Apart from the UserOp hash, its audit log equals that of a wanted payment.
    function test_S7_LIMIT_injectedPaymentWithinMandatePasses() public {
        bytes32 wanted = _payAndHashAuditLog(taxi, 50_000_00);
        bytes32 injected = _payAndHashAuditLog(taxi, 50_000_00);
        assertEq(idr.balanceOf(taxi), 100_000_00, "injected payment went through");
        assertEq(wanted, injected, "audit log cannot tell them apart");
        _reportPassed("S7");
    }

    /// @dev Hash of every audit field except userOpHash, which must name this very UserOp.
    function _payAndHashAuditLog(address merchant, uint256 amount) internal returns (bytes32) {
        PackedUserOperation memory op = _payOp(merchant, amount);
        vm.recordLogs();
        (bool accepted,) = _submit(_bundle(op));
        assertTrue(accepted);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != WakalahPolicy.MandatePayment.selector) continue;
            (address key, bytes32 cat, address token, uint256 amt, address feeTo, uint256 fee, bytes32 opHash) =
                abi.decode(logs[i].data, (address, bytes32, address, uint256, address, uint256, bytes32));
            assertEq(opHash, ep.getUserOpHash(op));
            return keccak256(abi.encode(logs[i].topics, key, cat, token, amt, feeTo, fee));
        }
        revert("no audit event");
    }
}
