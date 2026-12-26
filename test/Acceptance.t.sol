// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Install} from "kernel/src/types/Structs.sol";
import {WakalahTestBase} from "./utils/WakalahTestBase.sol";
import {WakalahPolicy} from "../src/WakalahPolicy.sol";

/// @notice S9 (R8): offer by the muwakkil and acceptance by the wakil. Each refusal is followed by a valid
///         acceptance and a payment on the same mandate.
contract AcceptanceTest is WakalahTestBase {
    bytes32 internal termsHash;

    function setUp() public override {
        super.setUp();
        _offer(MANDATE, _terms());
        termsHash = policy.getMandate(address(account), MANDATE).termsHash;
    }

    function _notOffered(bytes4 id, WakalahPolicy.Status status) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(WakalahPolicy.MandateNotOffered.selector, bytes32(id), status);
    }

    function _assertAcceptRefused(address caller, bytes4 id, bytes32 hash, bytes memory expected)
        internal
        returns (bytes memory ret)
    {
        bool ok;
        vm.prank(caller);
        (ok, ret) = address(policy).call(abi.encodeCall(policy.accept, (address(account), bytes32(id), hash)));
        assertFalse(ok, "acceptance went through");
        assertEq(ret, expected, "refused for a different reason");
    }

    function test_S9_paymentBeforeAcceptance() public {
        bytes memory reason = abi.encodeWithSelector(
            WakalahPolicy.MandateNotActive.selector, bytes32(MANDATE), WakalahPolicy.Status.Offered
        );
        _reportRejected("S9a", _assertRejected(_payOp(shop, 10_000_00), reason));
        _accept(MANDATE);
        _assertPays(shop, 10_000_00);
    }

    /// @dev The session key is the AI agent's key. The muwakkil's account cannot accept its own offer either.
    function test_S9_onlyTheWakilCanAccept() public {
        address[4] memory others = [wakil, address(account), muwakkil, stranger];
        for (uint256 i; i < others.length; ++i) {
            bytes memory reason = abi.encodeWithSelector(WakalahPolicy.NotWakil.selector, provider, others[i]);
            bytes memory ret = _assertAcceptRefused(others[i], MANDATE, termsHash, reason);
            if (i == 0) _report("S9b", "rejected", "direct call", ret);
        }
        _accept(MANDATE);
        _assertPays(shop, 10_000_00);
    }

    function test_S9_acceptingOtherTerms() public {
        WakalahPolicy.Terms memory t = _terms();
        t.feePerPayment = FEE * 2; // what the wakil would have liked
        bytes32 other = keccak256(abi.encode(t));
        bytes memory reason = abi.encodeWithSelector(WakalahPolicy.TermsMismatch.selector, termsHash, other);
        _report("S9c", "rejected", "direct call", _assertAcceptRefused(provider, MANDATE, other, reason));
        _accept(MANDATE);
        _assertPays(shop, 10_000_00);
    }

    function test_S9_withdrawnOfferCannotBeAccepted() public {
        _mustSucceed(_rootOp(_revokeCall(MANDATE)));
        bytes memory reason = _notOffered(MANDATE, WakalahPolicy.Status.Revoked);
        _report("S9d", "rejected", "direct call", _assertAcceptRefused(provider, MANDATE, termsHash, reason));
        bytes4 second = 0xa11ce002;
        _grant(second, _terms());
        _mustSucceed(_sessionOp(second, 0, _wrap(_executeBatch(_paymentCalls(shop, 10_000_00)))));
    }

    /// @dev Acceptance must not revive a revoked mandate, and there is nothing to accept without an offer.
    function test_acceptanceNeedsAnOpenOffer() public {
        _accept(MANDATE);
        _assertAcceptRefused(provider, MANDATE, termsHash, _notOffered(MANDATE, WakalahPolicy.Status.Active));
        _mustSucceed(_rootOp(_revokeCall(MANDATE)));
        _assertAcceptRefused(provider, MANDATE, termsHash, _notOffered(MANDATE, WakalahPolicy.Status.Revoked));
        bytes4 unknown = 0xa11ce003;
        _assertAcceptRefused(provider, unknown, termsHash, _notOffered(unknown, WakalahPolicy.Status.None));

        // Policy and signer without the execution hook: the offer is incomplete.
        bytes4 incomplete = 0xa11ce004;
        Install[] memory full = _packages(incomplete, _terms());
        Install[] memory p = new Install[](2);
        p[0] = full[0];
        p[1] = full[1];
        _mustSucceed(_rootOp(_installCall(p)));
        _assertAcceptRefused(provider, incomplete, termsHash, _notOffered(incomplete, WakalahPolicy.Status.Granted));
    }

    function test_acceptanceEventNamesWakilAndTerms() public {
        assertEq(termsHash, keccak256(abi.encode(_terms())));
        vm.expectEmit(address(policy));
        emit WakalahPolicy.MandateAccepted(address(account), MANDATE, provider, termsHash);
        _accept(MANDATE);
    }
}
