#!/usr/bin/env python3
"""Runs the same test suite against a policy that has ordinary spending limits but no wakalah terms.

The variant keeps the permitted recipients, the limits per payment and in total, the payment count, the gas
budget, the period and revocation. It drops the three checks that come from the contract of agency:
  R4  the fee must equal the agreed fee (it is still capped by the per-payment limit and counted in the total)
  R8  the wakil must accept before the key works
  -   the wakil or its fee account may not be a merchant
A test that fails here is a case that ordinary limits let through. Works on a temporary copy.
Usage: python3 script/limits-only.py > results/limits-only.txt
"""
import importlib.util, pathlib, re, subprocess, sys, tempfile

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("mutation_test", HERE / "mutation-test.py")
mt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mt)

PATCHES = [
    ("returns (address merchant, uint256 amount)\n    {", "returns (address merchant, uint256 amount, uint256 paid)\n    {"),
    ("(address merchant, uint256 amount) = _decodePayment(m, callData[4:]);", "(address merchant, uint256 amount, uint256 paid) = _decodePayment(m, callData[4:]);"),
    ("(address merchant, uint256 amount) = _decodePayment(m, data);", "(address merchant, uint256 amount,) = _decodePayment(m, data);"),
    ("(address recipient, uint256 paid) = _decodeTransfer(token, pointers, 1);", "address recipient;\n            (recipient, paid) = _decodeTransfer(token, pointers, 1);"),
    ("if (recipient != m.feeRecipient || paid != fee) revert", "if (paid > m.perTxLimit) revert PerTxLimitExceeded(paid, m.perTxLimit);\n            if (recipient != m.feeRecipient) revert"),
    ("uint256 outflow = amount + m.feePerPayment;", "uint256 outflow = amount + paid;"),
    ("m.status = Status.Offered;", "m.status = Status.Active;"),
    ('if (merchant.account == t.wakil) revert InvalidTerms("merchant is wakil");', ""),
    ('if (merchant.account == t.feeRecipient) revert InvalidTerms("merchant is feeRecipient");', ""),
]

# Only for the variant: how much the provider can take as its "fee" under the limits alone.
DRAIN_TEST = """// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Call} from "kernel/src/types/Structs.sol";
import {WakalahTestBase} from "./utils/WakalahTestBase.sol";

contract LimitsOnlyTest is WakalahTestBase {
    function test_VARIANT_feeUpToTheTotalLimit() public {
        _offer(MANDATE, _terms());
        uint256 left = TOTAL;
        while (left > 1) {
            uint256 fee = left - 1 > PER_TX ? PER_TX : left - 1;
            Call[] memory calls = _paymentCalls(shop, 1);
            calls[1] = _transfer(wakilTreasury, fee);
            _mustSucceed(_sessionOp(_wrap(_executeBatch(calls))));
            left -= fee + 1;
        }
        emit log_named_uint("agreed maximum fee", uint256(FEE) * MAX_PAYMENTS);
        emit log_named_uint("fee actually taken", idr.balanceOf(wakilTreasury));
        emit log_named_uint("total limit", TOTAL);
    }
}
"""


def main() -> int:
    source = (mt.ROOT / mt.SRC).read_text()
    for old, new in PATCHES:
        if source.count(old) != 1:
            print(f"ERROR     pattern found {source.count(old)} times: {old}")
            return 2
        source = source.replace(old, new)
    # There is nothing to accept in this variant, so the call does nothing.
    source, n = re.subn(r"(function accept\([^)]*\) external \{).*?\n    \}", r"\1}", source, flags=re.S)
    if n != 1:
        print("ERROR     accept() not found")
        return 2
    with tempfile.TemporaryDirectory() as tmp:
        work = mt.prepare(pathlib.Path(tmp) / "repo")
        (work / mt.SRC).write_text(source)
        (work / "test/LimitsOnly.t.sol").write_text(DRAIN_TEST)
        run = subprocess.run(["forge", "test", "-vv"], cwd=work, capture_output=True, text=True)
    output = run.stdout + run.stderr
    if "Suite result" not in output:
        print(output[-3000:])
        return 2
    # A failed invariant is printed over several lines, unlike the other tests.
    output = re.sub(r"\[FAIL: ([^\n]*)\n(?:(?!\[PASS|\[FAIL).*\n)*?\s*(invariant_\w+\()", r"[FAIL: \1] \2", output)
    for status, detail, name in sorted(set(re.findall(r"^\[(PASS|FAIL)([^\n]*?)\] (\w+)\(", output, re.M)), key=lambda x: (x[0], x[2])):
        print(f"{'SAME     ' if status == 'PASS' else 'DIFFERENT'}  {name}{detail}")
    print("\n" + "\n".join(sorted(set(re.findall(r"^\s*((?:agreed maximum|fee actually|total limit)[^\n]*)", output, re.M)))))
    print(re.search(r"\d+ tests passed, \d+ failed, \d+ skipped", output)[0])
    return 0


if __name__ == "__main__":
    sys.exit(main())
