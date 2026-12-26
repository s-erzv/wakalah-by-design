// Turns the raw `forge test -vvv` output into results/forge-tests.json. Nothing here decides pass or fail:
// the status comes from Forge, and outcome, phase and revert data from the RESULT lines the tests print.
import { readFileSync } from "node:fs";
import type { Hex } from "viem";
import { decodeRevert } from "../src/lib/errors.ts";
import { ROOT, writeJson } from "./env.ts";

const name = process.argv[2] ?? "forge-test-local";
const raw = readFileSync(`${ROOT}/results/${name}.txt`, "utf8");
type Test = { name: string; suite: string; status: "PASS" | "FAIL"; gas?: number; results: { id: string; outcome: string; phase: string; reason: string }[] };
const tests: Test[] = [];
let suite = "";
for (const line of raw.split("\n")) {
  const s = line.match(/^Ran \d+ tests? for \S+?:(\w+)/);
  if (s) suite = s[1]!;
  const t = line.match(/^\[(PASS|FAIL)[^\]]*\] (\w+)\(.*?\)(?: \(gas: (\d+)\))?/);
  if (t) tests.push({ name: t[2]!, suite, status: t[1] as Test["status"], gas: t[3] ? Number(t[3]) : undefined, results: [] });
  const r = line.match(/^\s*RESULT\|([^|]*)\|([^|]*)\|([^|]*)\|(0x[0-9a-fA-F]*)/);
  if (r) tests.at(-1)!.results.push({ id: r[1]!, outcome: r[2]!, phase: r[3]!, reason: decodeRevert(r[4] as Hex) });
}
const total = raw.match(/(\d+) tests passed, (\d+) failed, (\d+) skipped/);
if (!total) throw new Error("No Forge summary line found: incomplete output?");
if (tests.filter((t) => t.status === "PASS").length !== Number(total[1])) throw new Error("Parsed test count differs from Forge's own summary");
writeJson(`${ROOT}/results/${name}.json`, { source: `results/${name}.txt`, passed: Number(total[1]), failed: Number(total[2]), skipped: Number(total[3]), tests });
console.log(`${total[0]}. Wrote results/${name}.json`);
