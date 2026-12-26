// Checks the validation phase of real, mined UserOps against the ERC-7562 rules that matter here, from an
// opcode trace. This is not a full ERC-7562 implementation; the rules covered are listed in `rules`.
// Source: https://eips.ethereum.org/EIPS/eip-7562
import { type Address, type Hex, getAddress, keccak256, pad } from "viem";
import { readFileSync } from "node:fs";
import { ENTRY_POINT } from "../src/lib/wakalah.ts";
import { ROOT, connect, writeJson } from "./env.ts";

const BANNED = new Set([
  "GASPRICE", "GASLIMIT", "DIFFICULTY", "PREVRANDAO", "TIMESTAMP", "BASEFEE", "BLOCKHASH", "NUMBER", "SELFBALANCE", "BALANCE",
  "ORIGIN", "CREATE", "CREATE2", "COINBASE", "SELFDESTRUCT", "BLOBHASH", "BLOBBASEFEE", "INVALID",
]);
const CALLS = new Set(["CALL", "CALLCODE", "DELEGATECALL", "STATICCALL"]);
const STORAGE = new Set(["SLOAD", "SSTORE", "TLOAD", "TSTORE"]);

// stack: the top three items, top first, for calls, storage and hashing only. input: what is being hashed.
type Step = { op: string; depth: number; stack?: string[]; input?: string };
const TRACER = `{
  steps: [],
  step: function (log) {
    var op = log.op.toString(), s = { op: op, depth: log.getDepth() };
    var hash = op === "KECCAK256" || op === "SHA3";
    if (hash || /CALL$|CALLCODE$|LOAD$|STORE$/.test(op)) {
      s.stack = [];
      for (var i = 0; i < 3 && i < log.stack.length(); i++) s.stack.push(log.stack.peek(i).toString(16));
    }
    if (hash) {
      var offset = Number(log.stack.peek(0).toString()), size = Number(log.stack.peek(1).toString());
      if (size >= 32 && size <= 128) s.input = toHex(log.memory.slice(offset, offset + size));
    }
    this.steps.push(s);
  },
  fault: function () {},
  result: function () { return this.steps; }
}`;
const word = (s: string) => BigInt(`0x${s.replace(/^0x/, "")}`);
const toAddress = (s: string): Address => getAddress(pad(`0x${(word(s) & ((1n << 160n) - 1n)).toString(16)}`, { size: 20 }));

const env = await connect();
type E2E = { account: Address; scenarios: { id: string; txHash?: Hex }[]; gas: { operation: string; actualGasUsed?: string; txHash: Hex }[] };
const e2e = JSON.parse(readFileSync(`${ROOT}/results/e2e-${env.chainId}.json`, "utf8")) as E2E;

async function check(operation: string, txHash: Hex) {
  // Plain fetch: a trace can exceed viem's response size limit.
  const response = await fetch(env.rpcUrl, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "debug_traceTransaction", params: [txHash, { tracer: TRACER }] }),
  });
  const { result: structLogs, error } = await response.json() as { result?: Step[]; error?: { message: string } };
  if (!structLogs) throw new Error(`Cannot trace ${txHash}: ${error?.message}`);
  const violations: string[] = [];
  const associated = new Set<bigint>(); // keccak(account || x)
  const contracts = new Set<Address>();
  const access = { own: 0, associated: 0 };
  let frames: Address[] = []; // storage context per depth, starting at the account's validateUserOp
  let base = 0;
  let steps = 0;

  for (let i = 0; i < structLogs.length; i++) {
    const { op, depth, stack, input } = structLogs[i]!;
    const top = (n: number) => stack![n]!;
    if (!frames.length) {
      // The EntryPoint calls the account directly only to validate; execution goes through innerHandleOp.
      if (steps === 0 && depth === 1 && op === "CALL" && toAddress(top(1)) === getAddress(e2e.account)) {
        frames = [toAddress(top(1))];
        base = depth + 1;
      }
      continue;
    }
    if (depth < base) break; // validation is over
    frames.length = depth - base + 1;
    const self = frames[frames.length - 1]!;
    steps++;

    if (BANNED.has(op)) violations.push(`OP-011 ${op} in ${self}`);
    if (op === "GAS" && !CALLS.has(structLogs[i + 1]?.op ?? "")) violations.push(`OP-012 GAS not followed by a call in ${self}`);
    if (input && word(input.replace(/^0x/, "").slice(0, 64)) === BigInt(e2e.account)) {
      associated.add(BigInt(keccak256(`0x${input.replace(/^0x/, "")}`)));
    }
    if (STORAGE.has(op)) {
      const slot = word(top(0));
      if (self === getAddress(e2e.account)) access.own++;
      else if (slot === BigInt(e2e.account) || [...associated].some((s) => slot >= s && slot <= s + 128n)) access.associated++;
      else violations.push(`STO-021 ${op} of non-associated slot 0x${slot.toString(16)} in ${self}`);
    }
    if (CALLS.has(op)) {
      const target = toAddress(top(1));
      const isPrecompile = BigInt(target) <= 0x11n;
      if (op === "CALL" && word(top(2)) !== 0n && target !== ENTRY_POINT) violations.push(`OP-061 value sent to ${target}`);
      if (!isPrecompile) {
        contracts.add(target);
        if (((await env.client.getCode({ address: target })) ?? "0x") === "0x") violations.push(`OP-041 call to address without code ${target}`);
      }
      if (structLogs[i + 1]?.depth === depth + 1) frames.push(op === "DELEGATECALL" || op === "CALLCODE" ? self : target);
    }
  }
  if (steps === 0) throw new Error(`No validation phase found in ${txHash}`);
  console.log(`${violations.length ? "VIOLATION" : "ok       "} ${operation}: ${steps} steps, ${access.own} own and ${access.associated} associated storage accesses`);
  for (const v of new Set(violations)) console.log(`  ${v}`);
  return { operation, txHash, validationSteps: steps, storageAccesses: access, contractsCalled: [...contracts], violations: [...new Set(violations)] };
}

const operations = [];
for (const { operation, txHash } of e2e.gas.filter((g) => g.actualGasUsed !== undefined)) operations.push(await check(operation, txHash));
writeJson(`${ROOT}/results/erc7562-${env.chainId}.json`, {
  chainId: env.chainId, generatedAt: new Date().toISOString(),
  rules: ["OP-011 banned opcodes", "OP-012 GAS only before a call", "OP-041 no calls to addresses without code", "OP-061 no value transfers", "STO-010/STO-021 own or associated storage only"],
  operations,
});
if (operations.some((o) => o.violations.length)) process.exitCode = 1;
