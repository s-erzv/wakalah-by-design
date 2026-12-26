// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {PackedUserOperation} from "account-abstraction/interfaces/PackedUserOperation.sol";
import {Call} from "kernel/src/types/Structs.sol";
import {WakalahTestBase} from "./utils/WakalahTestBase.sol";

/// @notice A hostile wakil sends random payments, sometimes two per bundle, for as long as it likes.
contract MandateInvariantsTest is WakalahTestBase {
    uint256 internal initialBalance;
    uint256 public accepted;

    function setUp() public override {
        super.setUp();
        _grant(MANDATE, _terms());
        initialBalance = idr.balanceOf(address(account));
        targetContract(address(this));
        bytes4[] memory selectors = new bytes4[](1);
        selectors[0] = this.hostilePay.selector;
        targetSelector(FuzzSelector(address(this), selectors));
    }

    function hostilePay(uint8 to, uint256 amount, uint256 fee, bool two) external {
        address[4] memory recipients = [shop, taxi, stranger, wakil];
        amount = bound(amount, 0, uint256(PER_TX) * 11 / 10);
        fee = fee % 4 == 0 ? bound(fee, 0, uint256(FEE) * 2) : FEE;
        Call[] memory calls = new Call[](2);
        calls[0] = _transfer(recipients[to % 4], amount);
        calls[1] = _transfer(wakilTreasury, fee);
        bytes memory callData = _wrap(_executeBatch(calls));
        PackedUserOperation memory a = _sessionOp(MANDATE, 0, callData);
        bool ok;
        if (two) (ok,) = _submit(_bundle(a, _sessionOp(MANDATE, 1, callData)));
        else (ok,) = _submit(_bundle(a));
        if (ok) ++accepted;
    }

    /// @dev Guards against a vacuous run in which every payment was rejected.
    function afterInvariant() public view {
        assertGt(accepted, 0, "no payment was ever accepted");
    }

    function invariant_outflowStaysWithinMandate() public view {
        uint256 out = initialBalance - idr.balanceOf(address(account));
        assertLe(out, TOTAL);
        assertEq(out, idr.balanceOf(shop) + idr.balanceOf(taxi) + idr.balanceOf(wakilTreasury));
        assertEq(idr.balanceOf(stranger) + idr.balanceOf(wakil), 0);
        assertLe(idr.balanceOf(wakilTreasury), uint256(FEE) * MAX_PAYMENTS);
        assertEq(policy.getMandate(address(account), MANDATE).spent, out);
    }
}
