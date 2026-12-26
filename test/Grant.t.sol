// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Install} from "kernel/src/types/Structs.sol";
import {ModuleInstallFailed} from "kernel/src/types/Error.sol";
import {WakalahTestBase} from "./utils/WakalahTestBase.sol";
import {WakalahPolicy} from "../src/WakalahPolicy.sol";

/// @notice Terms that would make a mandate unclear or unenforceable are refused at grant.
contract GrantTest is WakalahTestBase {
    function _assertTermsRejected(WakalahPolicy.Terms memory t, string memory reason) internal {
        bytes memory data = _packages(MANDATE, t)[0].moduleData;
        vm.prank(address(account));
        vm.expectRevert(abi.encodeWithSelector(WakalahPolicy.InvalidTerms.selector, reason));
        policy.onInstall(data);
    }

    function test_unclearTermsAreRejected() public {
        WakalahPolicy.Terms memory t = _terms();
        t.validUntil = 0; // would mean "never expires" to the EntryPoint
        _assertTermsRejected(t, "validity");

        t = _terms();
        t.validAfter |= 0x800000000000; // would switch EntryPoint v0.9 to block numbers
        t.validUntil |= 0x800000000000;
        _assertTermsRejected(t, "validity");

        t = _terms();
        t.feeRecipient = address(0);
        _assertTermsRejected(t, "fee");

        t = _terms();
        t.feePerPayment = 0;
        _assertTermsRejected(t, "fee");

        t = _terms();
        t.merchants[1].account = wakilTreasury;
        _assertTermsRejected(t, "merchant is feeRecipient");

        t = _terms();
        t.wakil = address(0);
        _assertTermsRejected(t, "wakil");

        t = _terms();
        t.wakil = address(account);
        _assertTermsRejected(t, "wakil");

        t = _terms();
        t.wakil = t.sessionKey; // the AI's key must not be able to accept for the provider
        _assertTermsRejected(t, "wakil");

        t = _terms();
        t.merchants[1].account = provider;
        _assertTermsRejected(t, "merchant is wakil");

        t = _terms();
        t.merchants[1].account = shop;
        _assertTermsRejected(t, "duplicate merchant");

        t = _terms();
        t.merchants[1].category = bytes32(0);
        _assertTermsRejected(t, "merchant");

        t = _terms();
        t.merchants = new WakalahPolicy.Merchant[](0);
        _assertTermsRejected(t, "merchants");

        t = _terms();
        t.totalLimit = t.perTxLimit - 1;
        _assertTermsRejected(t, "limits");

        t = _terms();
        t.maxPayments = 0;
        _assertTermsRejected(t, "maxPayments");

        t = _terms();
        t.token = address(account);
        _assertTermsRejected(t, "token");

        _grant(MANDATE, _terms());
        _assertPays(shop, 10_000_00);
    }

    /// @dev R7: the key named in the audit log must be the key Kernel verifies.
    function test_keyInMandateMustMatchSigner() public {
        Install[] memory p = _packages(MANDATE, _terms());
        p[1].moduleData = abi.encodePacked(bytes32(MANDATE), stranger);
        OpOutcome memory o = _outcomes(_bundle(_rootOp(_installCall(p))))[0];
        assertFalse(o.success);
        assertEq(o.revertReason, abi.encodeWithSelector(ModuleInstallFailed.selector));
        _grant(MANDATE, _terms());
        _assertPays(shop, 10_000_00);
    }

    function test_mandateIdIsNeverReused() public {
        _grant(MANDATE, _terms());
        _mustSucceed(_rootOp(_revokeCall(MANDATE)));
        bytes memory data = _packages(MANDATE, _terms())[0].moduleData;
        vm.prank(address(account));
        vm.expectRevert(abi.encodeWithSelector(WakalahPolicy.MandateAlreadyExists.selector, bytes32(MANDATE)));
        policy.onInstall(data);
    }

    /// @dev Without the hook there would be no audit event, so the policy refuses to run without it.
    function test_mandateWithoutHookIsUnusable() public {
        Install[] memory full = _packages(MANDATE, _terms());
        Install[] memory p = new Install[](2);
        p[0] = full[0];
        p[1] = full[1];
        _mustSucceed(_rootOp(_installCall(p)));
        bytes memory reason = abi.encodeWithSelector(
            WakalahPolicy.MandateNotActive.selector, bytes32(MANDATE), WakalahPolicy.Status.Granted
        );
        _assertRejected(_payOp(shop, 10_000_00), reason);
    }
}
