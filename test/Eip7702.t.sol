// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {Kernel} from "kernel/src/Kernel.sol";
import {Kernel7702} from "kernel/src/Kernel7702.sol";
import {Install} from "kernel/src/types/Structs.sol";
import {WakalahTestBase} from "./utils/WakalahTestBase.sol";
import {WakalahPolicy} from "../src/WakalahPolicy.sol";

/// @notice S8: the account is an EOA delegated to Kernel through EIP-7702, and the wakil holds the EOA key.
contract Eip7702Test is WakalahTestBase {
    /// @dev The key the wakil was given: the EOA's main key, not a session key.
    uint256 internal mainKeyHeldByWakil;

    function setUp() public override {
        super.setUp();
        mainKeyHeldByWakil = muwakkilKey;
        _grant(MANDATE, _terms());
    }

    function _deployAccount() internal override returns (Kernel) {
        Kernel7702 implementation = new Kernel7702(ep);
        vm.signAndAttachDelegation(address(implementation), muwakkilKey);
        (bool ok,) = muwakkil.call(""); // the delegation is applied with this transaction
        assertTrue(ok);
        assertEq(muwakkil.code, abi.encodePacked(hex"ef0100", address(implementation)));
        return Kernel(payable(muwakkil));
    }

    /// @dev Control: on the same EOA, a wakil that holds only the session key IS bounded.
    function test_S8_control_sessionKeyOn7702IsStillBounded() public {
        bytes memory reason =
            abi.encodeWithSelector(WakalahPolicy.PerTxLimitExceeded.selector, uint256(PER_TX) + 1, uint256(PER_TX));
        _reportRejected("S8.control", _assertRejected(_payOp(shop, uint256(PER_TX) + 1), reason));
        _assertPays(shop, PER_TX);
    }

    /// @dev LIMIT (R1, R2). A plain transaction from the EOA never enters Kernel or the policy.
    function test_S8_LIMIT_mainKeyIgnoresAllowlistAndLimits() public {
        uint256 amount = uint256(TOTAL) * 2;
        assertEq(vm.addr(mainKeyHeldByWakil), address(account));
        vm.prank(vm.addr(mainKeyHeldByWakil), vm.addr(mainKeyHeldByWakil));
        idr.transfer(stranger, amount);
        assertEq(idr.balanceOf(stranger), amount);
        _reportPassed("S8a");
    }

    /// @dev LIMIT (R5). Revoking the mandate does not touch the main key.
    function test_S8_LIMIT_mainKeySurvivesRevocation() public {
        _mustSucceed(_rootOp(_revokeCall(MANDATE)));
        bytes memory reason = abi.encodeWithSelector(
            WakalahPolicy.MandateNotActive.selector, bytes32(MANDATE), WakalahPolicy.Status.Revoked
        );
        _assertRejected(_payOp(shop, 10_000_00), reason);

        vm.prank(vm.addr(mainKeyHeldByWakil), vm.addr(mainKeyHeldByWakil));
        idr.transfer(stranger, 10_000_00);
        assertEq(idr.balanceOf(stranger), 10_000_00);
        _reportPassed("S8b");
    }

    /// @dev LIMIT (R5). Even moving Kernel's root to a new key leaves the EOA key in power: UserOps signed
    ///      by it stop working, plain transactions do not.
    function test_S8_LIMIT_mainKeySurvivesRootRotation() public {
        Install[] memory p = new Install[](1);
        p[0] = Install(1, address(rootValidator), abi.encodePacked(makeAddr("wakalah.new-root")), "");
        _mustSucceed(
            _rootOp(abi.encodeWithSignature("setRoot((uint256,address,bytes,bytes)[],bool,bytes)", p, false, ""))
        );
        PackedUserOperation memory op = _rootOp(_executeOne(address(idr), abi.encodeCall(idr.transfer, (stranger, 1))));
        _assertRejected(_bundle(op), _failedOp(0, "AA24 signature error"));

        vm.prank(vm.addr(mainKeyHeldByWakil), vm.addr(mainKeyHeldByWakil));
        idr.transfer(stranger, 10_000_00);
        assertEq(idr.balanceOf(stranger), 10_000_00);
        _reportPassed("S8c");
    }
}
