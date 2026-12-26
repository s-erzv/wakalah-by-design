// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Kernel} from "kernel/src/Kernel.sol";
import {Call} from "kernel/src/types/Structs.sol";
import {UnauthorizedCallData, Unauthorized} from "kernel/src/types/Error.sol";

import {WakalahTestBase} from "./utils/WakalahTestBase.sol";
import {WakalahPolicy} from "../src/WakalahPolicy.sol";
import {MockIDR} from "../src/MockIDR.sol";

/// @notice Ways around the mandate. `paired` runs a valid payment on the same setup after each rejection.
contract BypassPathsTest is WakalahTestBase {
    function setUp() public override {
        super.setUp();
        _grant(MANDATE, _terms());
    }

    modifier paired() {
        _;
        _assertPays(shop, 10_000_00);
    }

    /// @dev Replaces the payment leg and keeps a correct fee leg, so only the replacement can be at fault.
    function _assertLegRejected(string memory id, Call memory leg, bytes memory reason) internal {
        Call[] memory calls = _paymentCalls(shop, 10_000_00);
        calls[0] = leg;
        _reportRejected(id, _assertRejected(_sessionOp(_wrap(_executeBatch(calls))), reason));
    }

    function _target(address target) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(WakalahPolicy.TargetNotAllowed.selector, target);
    }

    function _function(bytes4 selector) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(WakalahPolicy.TokenFunctionNotAllowed.selector, selector);
    }

    /*//////////////////////////////////////////////////////////////
                             TOKEN FUNCTIONS
    //////////////////////////////////////////////////////////////*/

    /// @dev Approving even an allowed merchant is refused: an allowance escapes the cumulative limit.
    function test_B01_approve() public paired {
        bytes memory data = abi.encodeCall(IERC20.approve, (shop, 10_000_00));
        _assertLegRejected("B01", Call(address(idr), 0, data), _function(IERC20.approve.selector));
    }

    function test_B02_transferFrom() public paired {
        bytes memory data = abi.encodeCall(IERC20.transferFrom, (address(account), shop, 10_000_00));
        _assertLegRejected("B02", Call(address(idr), 0, data), _function(IERC20.transferFrom.selector));
    }

    function test_B03_anotherToken() public paired {
        MockIDR other = new MockIDR();
        other.mint(address(account), 10_000_00);
        bytes memory data = abi.encodeCall(IERC20.transfer, (shop, 10_000_00));
        _assertLegRejected("B03", Call(address(other), 0, data), _target(address(other)));
    }

    /*//////////////////////////////////////////////////////////////
                            BATCH AND MODES
    //////////////////////////////////////////////////////////////*/

    function test_B04_extraCallHiddenInBatch() public paired {
        Call[] memory calls = new Call[](3);
        calls[0] = _transfer(shop, 10_000_00);
        calls[1] = _transfer(wakilTreasury, FEE);
        calls[2] = Call(address(idr), 0, abi.encodeCall(IERC20.approve, (wakil, type(uint256).max)));
        bytes memory reason =
            abi.encodeWithSelector(WakalahPolicy.UnexpectedCallCount.selector, uint256(2), uint256(3));
        _reportRejected("B04", _assertRejected(_sessionOp(_wrap(_executeBatch(calls))), reason));
    }

    function _assertModeRejected(string memory id, bytes32 mode, bytes memory executionData) internal {
        bytes memory callData = _wrap(abi.encodeCall(Kernel.execute, (mode, executionData)));
        bytes memory reason = abi.encodeWithSelector(WakalahPolicy.ExecutionModeNotAllowed.selector, mode);
        _reportRejected(id, _assertRejected(_sessionOp(callData), reason));
    }

    function test_B05_delegatecall() public paired {
        bytes memory data = abi.encodePacked(address(idr), abi.encodeCall(IERC20.transfer, (shop, 1)));
        _assertModeRejected("B05", bytes32(bytes1(0xff)), data);
    }

    function test_B06_singleCallWithoutFeeLeg() public paired {
        bytes memory data = abi.encodePacked(address(idr), uint256(0), abi.encodeCall(IERC20.transfer, (shop, 1)));
        _assertModeRejected("B06", bytes32(0), data);
    }

    /// @dev "Try" mode swallows failures: a payment could fail while the fee is still taken.
    function test_B07_tryModeBatch() public paired {
        _assertModeRejected("B07", bytes32(bytes2(0x0101)), abi.encode(_paymentCalls(shop, 10_000_00)));
    }

    /*//////////////////////////////////////////////////////////////
                          ACCOUNT AND MODULES
    //////////////////////////////////////////////////////////////*/

    function test_B08_callsToAccountAndModules() public paired {
        address[5] memory targets =
            [address(account), address(policy), address(sessionSigner), address(rootValidator), address(ep)];
        for (uint256 i; i < targets.length; ++i) {
            bytes memory data = abi.encodeCall(policy.revoke, (bytes32(MANDATE)));
            _assertLegRejected(string.concat("B08.", vm.toString(i)), Call(targets[i], 0, data), _target(targets[i]));
        }
    }

    function test_B09_nativeValue() public paired {
        Call memory leg = _transfer(shop, 10_000_00);
        leg.value = 1;
        _assertLegRejected(
            "B09", leg, abi.encodeWithSelector(WakalahPolicy.NativeValueNotAllowed.selector, uint256(1))
        );
    }

    /// @dev Kernel rejects these itself: the session key was granted `execute` only.
    function test_B10_otherAccountFunctionsAndFallback() public paired {
        bytes4[6] memory selectors = [
            bytes4(keccak256("upgradeToAndCall(address,bytes)")),
            bytes4(keccak256("setRoot(bytes21)")),
            Kernel.grantAccess.selector,
            Kernel.uninstallModule.selector,
            Kernel.executeUserOp.selector, // nested wrapper
            bytes4(0xdeadbeef) // unknown selector: would reach the fallback
        ];
        bytes memory reason = abi.encodeWithSelector(UnauthorizedCallData.selector);
        for (uint256 i; i < selectors.length; ++i) {
            bytes memory callData = _wrap(abi.encodePacked(selectors[i], new bytes(96)));
            _reportRejected(string.concat("B10.", vm.toString(i)), _assertRejected(_sessionOp(callData), reason));
        }
    }

    /// @dev Calling execute without the executeUserOp wrapper would skip the hook, hence the audit event.
    function test_B11_skipExecutionHook() public paired {
        bytes memory reason = abi.encodeWithSelector(UnauthorizedCallData.selector);
        PackedUserOperation memory op = _sessionOp(_executeBatch(_paymentCalls(shop, 10_000_00)));
        _reportRejected("B11", _assertRejected(op, reason));
    }

    function test_B12_wakilCallsAccountDirectly() public paired {
        vm.startPrank(wakil);
        vm.expectRevert(Unauthorized.selector);
        account.execute(BATCH, abi.encode(_paymentCalls(shop, 10_000_00)));
        vm.expectRevert(Unauthorized.selector);
        account.executeFromExecutor(BATCH, abi.encode(_paymentCalls(shop, 10_000_00)));
        vm.stopPrank();
        _report("B12", "rejected", "direct call", abi.encodeWithSelector(Unauthorized.selector));
    }

    /*//////////////////////////////////////////////////////////////
                               SIGNATURES
    //////////////////////////////////////////////////////////////*/

    /// @dev 0x40 is Kernel's chain-agnostic mode: the same signature would be valid on other chains.
    function test_B13_crossChainReplayableMode() public paired {
        uint192 key = _sessionNonceKey(MANDATE, 0) | uint192(bytes24(bytes1(0x40)));
        PackedUserOperation memory op =
            _signSession(_op(key, _wrap(_executeBatch(_paymentCalls(shop, 10_000_00)))), wakilKey);
        bytes memory reason =
            abi.encodeWithSelector(WakalahPolicy.ValidationModeNotAllowed.selector, bytes1(0x40));
        _reportRejected("B13", _assertRejected(op, reason));
    }

    /// @dev ERC-1271: a permit or an order signed "by the account" would bypass every payment check.
    function test_B14_erc1271SignatureBySessionKey() public paired {
        bytes32 hash = keccak256("permit");
        bytes32 digest = _accountTypedData(keccak256(abi.encode(keccak256("PersonalSign(bytes prefixed)"), hash)));

        bytes[] memory sigs = new bytes[](2);
        sigs[1] = _sign(wakilKey, digest);
        bytes memory sessionSig = abi.encodePacked(bytes1(0x02), MANDATE, abi.encode(sigs));
        assertEq(account.isValidSignature(hash, sessionSig), bytes4(0xffffffff));

        // The signature itself is good, so the refusal can only come from the policy.
        vm.prank(address(account));
        assertEq(sessionSigner.checkSignature(MANDATE, address(this), digest, sigs[1]), bytes4(0x1626ba7e));
        assertEq(policy.checkSignaturePolicy(MANDATE, address(this), digest, ""), 1);

        // Positive pair: the muwakkil can still sign for the account.
        bytes memory rootSig = abi.encodePacked(bytes1(0), _sign(muwakkilKey, digest));
        assertEq(account.isValidSignature(hash, rootSig), bytes4(0x1626ba7e));
        _report("B14", "rejected", "ERC-1271", hex"ffffffff");
    }

    /*//////////////////////////////////////////////////////////////
                             ECONOMIC PATHS
    //////////////////////////////////////////////////////////////*/

    /// @dev Many tiny payments, each charging the flat fee.
    function test_B15_feeFarming() public {
        for (uint256 i; i < MAX_PAYMENTS; ++i) {
            _assertPays(shop, 1);
        }
        bytes memory reason =
            abi.encodeWithSelector(WakalahPolicy.PaymentCountExceeded.selector, uint256(MAX_PAYMENTS));
        _reportRejected("B15", _assertRejected(_payOp(shop, 1), reason));
        assertEq(idr.balanceOf(wakilTreasury), uint256(FEE) * MAX_PAYMENTS);
    }

    function test_B16_zeroAmountToCollectFee() public paired {
        bytes memory reason = abi.encodeWithSelector(WakalahPolicy.ZeroAmount.selector);
        _reportRejected("B16", _assertRejected(_payOp(shop, 0), reason));
    }

    /// @dev The wakil may be its own bundler, so an inflated gas price is a transfer of ETH to the wakil.
    function test_B17_drainEthThroughGasPrice() public paired {
        PackedUserOperation memory op = _payOp(shop, 10_000_00);
        uint256 price = 100 gwei;
        op.gasFees = bytes32((price << 128) | price);
        op = _signSession(op, wakilKey);
        bytes memory reason = abi.encodeWithSelector(
            WakalahPolicy.GasBudgetExceeded.selector, (MAX_OP_COST / GAS_PRICE) * price, uint256(GAS_BUDGET)
        );
        _reportRejected("B17", _assertRejected(op, reason));
    }

    function test_B18_malformedTransferArguments() public paired {
        bytes memory reason = abi.encodeWithSelector(WakalahPolicy.MalformedTransfer.selector);
        bytes memory dirty = abi.encodeWithSelector(
            IERC20.transfer.selector, uint256(uint160(shop)) | (uint256(1) << 200), uint256(10_000_00)
        );
        _assertLegRejected("B18.0", Call(address(idr), 0, dirty), reason);
        bytes memory trailing = abi.encodePacked(abi.encodeCall(IERC20.transfer, (shop, 10_000_00)), uint256(1));
        _assertLegRejected("B18.1", Call(address(idr), 0, trailing), reason);
    }

    /*//////////////////////////////////////////////////////////////
                                 AUDIT LOG
    //////////////////////////////////////////////////////////////*/

    /// @dev LIMIT of R7. The root key can emit a payment event without a payment. The UserOp hash exposes
    ///      it: the matching UserOperationEvent has a root nonce, not the mandate's.
    function test_B19_LIMIT_rootCanForgeAuditEventButHashExposesIt() public {
        bytes memory fake = _executeBatch(_paymentCalls(shop, 10_000_00));
        bytes32 hookId = bytes32(abi.encodePacked(bytes2(0x0102), MANDATE, bytes26(0)));
        PackedUserOperation memory op =
            _rootOp(_executeOne(address(policy), abi.encodeCall(policy.preCheck, (hookId, address(ep), 0, fake))));
        vm.recordLogs();
        (bool accepted,) = _submit(_bundle(op));
        assertTrue(accepted);
        assertEq(idr.balanceOf(shop), 0, "no payment happened");

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool forged;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != WakalahPolicy.MandatePayment.selector) continue;
            forged = true;
            (,,,,,, bytes32 opHash) =
                abi.decode(logs[i].data, (address, bytes32, address, uint256, address, uint256, bytes32));
            assertEq(opHash, ep.getUserOpHash(op));
        }
        assertTrue(forged);
        assertEq(bytes2(bytes32(op.nonce)), bytes2(0x0000), "root nonce, not a permission nonce");
        _reportPassed("B19");
    }

    /// @dev Another caller cannot write events or state for this account.
    function test_B20_outsiderCannotForgeOrRevoke() public paired {
        bytes32 hookId = bytes32(abi.encodePacked(bytes2(0x0102), MANDATE, bytes26(0)));
        bytes memory data = _executeBatch(_paymentCalls(shop, 10_000_00));
        bytes memory reason = abi.encodeWithSelector(
            WakalahPolicy.MandateNotActive.selector, bytes32(MANDATE), WakalahPolicy.Status.None
        );
        vm.startPrank(wakil);
        vm.expectRevert(reason);
        policy.preCheck(hookId, address(ep), 0, data);
        vm.expectRevert(reason);
        policy.revoke(MANDATE);
        vm.stopPrank();
        _report("B20", "rejected", "direct call", reason);
    }

    /// @dev LIMIT of R2. Budget is consumed in validation, so a payment that fails in execution still counts.
    function test_B21_LIMIT_failedPaymentConsumesBudget() public {
        uint256 balance = idr.balanceOf(address(account));
        _mustSucceed(_rootOp(_executeOne(address(idr), abi.encodeCall(IERC20.transfer, (stranger, balance)))));
        OpOutcome memory o = _outcomes(_bundle(_payOp(shop, 10_000_00)))[0];
        assertFalse(o.success);
        assertEq(policy.getMandate(address(account), MANDATE).spent, 10_000_00 + FEE);
        _report("B21", "budget consumed", "execution", o.revertReason);
    }

    /*//////////////////////////////////////////////////////////////
                                  FUZZ
    //////////////////////////////////////////////////////////////*/

    /// @dev Corrupts one word of a valid session calldata. Whatever is accepted may only move money to the
    ///      allowed merchants and the fee recipient, within the limits.
    function testFuzz_B22_corruptedCalldataNeverEscapesTheMandate(uint256 position, bytes32 word) public {
        bytes memory callData = _wrap(_executeBatch(_paymentCalls(shop, 10_000_00)));
        position = bound(position, 0, callData.length - 32);
        for (uint256 i; i < 32; ++i) {
            callData[position + i] = word[i];
        }
        uint256 balance = idr.balanceOf(address(account));
        uint256 ethBefore = address(account).balance + ep.balanceOf(address(account));
        (bool accepted,) = _submit(_bundle(_sessionOp(callData)));
        uint256 out = balance - idr.balanceOf(address(account));
        assertEq(out, idr.balanceOf(shop) + idr.balanceOf(taxi) + idr.balanceOf(wakilTreasury));
        assertLe(out, uint256(PER_TX) + FEE);
        assertLe(idr.balanceOf(wakilTreasury), FEE);
        assertEq(idr.allowance(address(account), shop), 0);
        if (!accepted) assertEq(out, 0);
        assertLe(ethBefore - address(account).balance - ep.balanceOf(address(account)), MAX_OP_COST);
    }
}
