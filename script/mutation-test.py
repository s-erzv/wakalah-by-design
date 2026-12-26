#!/usr/bin/env python3
"""Removes one check at a time from WakalahPolicy and expects the test suite to fail.

A surviving mutant means a check that no test depends on. Works on a temporary copy, so the
repository is not modified. Usage: python3 script/mutation-test.py > results/mutation.txt
"""
import concurrent.futures, pathlib, queue, re, shutil, subprocess, sys, tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = "src/WakalahPolicy.sol"
MUTANTS = [  # (name, original, replacement)
    ("R1 merchant allowlist", "if (_categories[id][merchant][msg.sender] == bytes32(0)) revert MerchantNotAllowed(merchant);", ""),
    ("R2 per-payment limit", "if (amount > m.perTxLimit) revert", "if (false) revert"),
    ("R2 cumulative limit", "if (outflow > remaining) revert TotalLimitExceeded(outflow, remaining);", ""),
    ("R2 spent not written", "m.spent += uint128(outflow);", ""),
    ("R2 fee not counted", "uint256 outflow = amount + m.feePerPayment;", "uint256 outflow = amount;"),
    ("R2 payment count", "if (m.paymentCount >= m.maxPayments) revert", "if (false) revert"),
    ("R2 gas budget", "if (maxCost > remaining) revert", "if (false) revert"),
    ("R2 zero amount", "if (amount == 0) revert ZeroAmount();", ""),
    ("R3 validUntil not returned", "| (uint256(m.validUntil) << 160)", ""),
    ("R3 validAfter not returned", "(uint256(m.validAfter) << 208) |", ""),
    ("R4 fee amount", "|| paid != fee) revert", ") revert"),
    ("R4 fee recipient", "if (recipient != m.feeRecipient || paid != fee)", "if (paid != fee)"),
    ("R5 status in validation", "Mandate storage m = _mandates[id][msg.sender];\n        if (m.status != Status.Active) revert MandateNotActive(id, m.status);\n\n        // Highest", "Mandate storage m = _mandates[id][msg.sender];\n\n        // Highest"),
    ("R5 status in execution", "if (m.status != Status.Active) revert MandateNotActive(mandateId, m.status);\n\n        (address merchant", "(address merchant"),
    ("R7 key binding", "if (actual != m.sessionKey) revert", "if (false) revert"),
    ("R7 userOpHash", "ENTRY_POINT.getCurrentUserOpHash()", "bytes32(0)"),
    ("shape: call target", "if (target != token) revert TargetNotAllowed(target);", ""),
    ("shape: token function", "if (bytes4(data) != IERC20.transfer.selector) revert TokenFunctionNotAllowed(bytes4(data));", ""),
    ("shape: native value", "if (value != 0) revert NativeValueNotAllowed(value);", ""),
    ("shape: call count", "if (pointers.length != expectedCalls) revert", "if (pointers.length < expectedCalls) revert"),
    ("shape: execution mode", "if (mode != BATCH_DEFAULT) revert ExecutionModeNotAllowed(mode);", ""),
    ("shape: validation mode", "if (validationMode != 0) revert", "if (false) revert"),
    ("shape: transfer length", "if (data.length != 68) revert MalformedTransfer();", ""),
    ("shape: dirty recipient", "if (rawRecipient >> 160 != 0) revert MalformedTransfer();", ""),
    ("ERC-1271 refusal", "return POLICY_FAILED;", "return POLICY_SUCCESS;"),
    ("R8 payment before acceptance", "m.status = Status.Offered;", "m.status = Status.Active;"),
    ("R8 offer status", "if (m.status != Status.Offered) revert MandateNotOffered(mandateId, m.status);", ""),
    ("R8 caller is wakil", "if (msg.sender != m.wakil) revert NotWakil(m.wakil, msg.sender);", ""),
    ("R8 same terms", "if (termsHash != m.termsHash) revert TermsMismatch(m.termsHash, termsHash);", ""),
    ("R8 wakil is not the session key", " || t.wakil == t.sessionKey) revert", ") revert"),
    ("R8 merchant is not the wakil", 'if (merchant.account == t.wakil) revert InvalidTerms("merchant is wakil");', ""),
    ("mandate id reuse", "if (m.status != Status.None) revert MandateAlreadyExists(id);", ""),
]


WORKERS = 4


def prepare(work: pathlib.Path) -> pathlib.Path:
    work.mkdir()
    for name in ("src", "test"):
        shutil.copytree(ROOT / name, work / name)
    for name in ("foundry.toml", "remappings.txt"):
        shutil.copy(ROOT / name, work / name)
    (work / "results").mkdir()
    (work / "lib").symlink_to(ROOT / "lib")
    return work


def failing_tests(work: pathlib.Path, source: str) -> list[str]:
    (work / SRC).write_text(source)
    run = subprocess.run(["forge", "test"], cwd=work, capture_output=True, text=True)
    output = run.stdout + run.stderr
    if "Suite result" not in output:
        raise RuntimeError(f"did not compile\n{output[-1500:]}")
    return sorted(set(re.findall(r"^\[FAIL[^\n]*\] (\w+)\(", output, re.M)))


def main() -> int:
    original = (ROOT / SRC).read_text()
    for name, old, _ in MUTANTS:
        if original.count(old) != 1:
            print(f"ERROR     {name}: pattern found {original.count(old)} times")
            return 2
    survived = 0
    with tempfile.TemporaryDirectory() as tmp, concurrent.futures.ThreadPoolExecutor(WORKERS) as pool:
        # Each worker has its own copy, so no two mutants share a source file or build cache.
        free: queue.Queue[pathlib.Path] = queue.Queue()
        for i in range(WORKERS):
            free.put(prepare(pathlib.Path(tmp) / f"repo{i}"))

        def run(source: str) -> list[str]:
            work = free.get()
            try:
                return failing_tests(work, source)
            finally:
                free.put(work)

        baseline = run(original)
        if baseline:
            print("ERROR     baseline fails:", baseline)
            return 2
        print("PASS      baseline (no change)", flush=True)
        for (name, _, _), failed in zip(MUTANTS, pool.map(run, [original.replace(old, new) for _, old, new in MUTANTS])):
            survived += not failed
            print(f"{'KILLED  ' if failed else 'SURVIVED'}  {name}: {', '.join(failed) or '-'}", flush=True)
    print(f"\n{len(MUTANTS) - survived}/{len(MUTANTS)} mutants killed")
    return 1 if survived else 0


if __name__ == "__main__":
    sys.exit(main())
