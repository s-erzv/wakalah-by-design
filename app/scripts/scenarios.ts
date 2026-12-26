// Runs S0-S9 against a live chain and records what happened in results/e2e-<chainId>.json.
//
// Every operation that should be refused is submitted twice: to the bundler, to see its answer, and directly
// to the EntryPoint, so that the refusal is mined and has a transaction hash.
import { execFileSync } from "node:child_process";
import { type Address, BaseError, type Hex, encodeFunctionData, erc20Abi, maxUint256, parseEther, parseUnits } from "viem";
import { type PrivateKeyAccount, generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { decodeRevert, readableError } from "../src/lib/errors.ts";
import type { Gas, Op } from "../src/lib/ops.ts";
import {
  type Call, type Terms, category, executeBatch, grantCallData, newMandateId, payCallData, policyAbi, padId, revokeCallData,
  STATUS, sessionNonceKey, termsHash, transferCall, withHook,
} from "../src/lib/wakalah.ts";
import { accept, ensureAccount, fund, mined } from "./account.ts";
import { ROOT, connect, loadDeployment, writeJson } from "./env.ts";
import { type Sent, type Signer, mustSend, prepare, send, sendDirect, sendViaBundler } from "./send.ts";

type Row = {
  id: string; requirement: string; scenario: string; expected: "accepted" | "rejected"; observed: string; asExpected: boolean;
  reason?: string; phase?: string; bundlerResponse?: string; txHash?: Hex; gasUsed?: bigint; note?: string;
};

const env = await connect();
const d = loadDeployment(env.chainId);
const idr = (n: number) => parseUnits(String(n), 2);
const fresh = () => privateKeyToAccount(generatePrivateKey());
const [shop, taxi, stranger, treasury] = [fresh().address, fresh().address, fresh().address, fresh().address];
const wakil: Signer = { kind: "session", key: env.wakil };
const root: Signer = { kind: "root", key: env.muwakkil };
// Enough for every prefund below; otherwise a refusal could come from the EntryPoint (AA21), not the mandate.
const GAS_FUNDS = parseEther(env.chainId === 31337 ? "0.1" : "0.0007");
const rows: Row[] = [];
// Acceptance is a plain transaction, not a UserOp, so it has no actualGasUsed.
const gasTable: { operation: string; actualGasUsed?: bigint; transactionGasUsed: bigint; txHash: Hex; via: string }[] = [];

const now = async () => Number((await env.client.getBlock()).timestamp);
const balance = (who: Address) =>
  env.client.readContract({ address: d.token, abi: erc20Abi, functionName: "balanceOf", args: [who] });

function add(row: Omit<Row, "asExpected">): void {
  const asExpected = row.observed === row.expected;
  rows.push({ ...row, asExpected });
  console.log(`${asExpected ? "as expected " : "UNEXPECTED  "}${row.id.padEnd(10)} ${row.observed.padEnd(9)} ${row.scenario}${row.reason ? ` | ${row.reason}` : ""}`);
}

async function terms(overrides: Partial<Terms> = {}): Promise<Terms> {
  const t = await now();
  return {
    token: d.token, wakil: env.provider.address, sessionKey: env.wakil.address, feeRecipient: treasury, feePerPayment: idr(1_000), perTxLimit: idr(100_000),
    totalLimit: idr(250_000), maxPayments: 10, validAfter: t - 60, validUntil: t + 86_400, gasBudget: parseEther("0.01"),
    merchants: [{ account: shop, category: category("groceries") }, { account: taxi, category: category("transport") }],
    ...overrides,
  };
}

function recordGas(operation: string, sent: Extract<Sent, { status: "included" }>): void {
  gasTable.push({
    operation, actualGasUsed: sent.results[0]!.actualGasUsed, transactionGasUsed: sent.txGasUsed, txHash: sent.txHash, via: sent.via,
  });
}

async function offer(account: Address, owner: Signer, t: Terms, label?: string): Promise<Hex> {
  const id = newMandateId(t);
  const sent = await mustSend(env, await prepare(env, account, 0n, grantCallData(d, id, t), owner));
  if (label) recordGas(label, sent);
  return id;
}

/** Offer by the muwakkil, then acceptance by the wakil. */
async function grant(account: Address, owner: Signer, t: Terms): Promise<Hex> {
  const id = await offer(account, owner, t);
  await accept(env, d, account, id, termsHash(t));
  return id;
}

/** A direct call to the policy that must be refused. Simulated only: no transaction is sent. */
async function acceptRefused(id: string, scenario: string, caller: Address, mandateId: Hex, hash: Hex, reasonIncludes: string): Promise<void> {
  const data = encodeFunctionData({ abi: policyAbi, functionName: "accept", args: [account, padId(mandateId), hash] });
  const revert = await env.client.call({ account: caller, to: d.policy, data }).then(() => undefined, (e: unknown) => {
    if (!(e instanceof BaseError)) throw e;
    const raw = e.walk((x) => typeof (x as { data?: unknown }).data === "string") as { data?: Hex } | null;
    if (!raw?.data) throw e;
    return raw.data;
  });
  const reason = revert && decodeRevert(revert);
  add({ id, requirement: "R8", scenario, expected: "rejected", observed: !reason ? "accepted" : reason.includes(reasonIncludes) ? "rejected" : "rejected for another reason", reason, phase: "simulated call", note: "Simulated against the live chain, so there is no transaction hash" });
}

// A refused payment cannot be estimated, and no payment has been accepted yet at that point.
const OFFERED_GAS: Gas = { verificationGasLimit: 400_000n, callGasLimit: 300_000n, preVerificationGas: 120_000n };
let sessionGas: Gas | undefined; // taken from the first accepted payment, reused for ops that cannot be estimated
const sessionOp = (account: Address, id: Hex, callData: Hex, lane = 0) =>
  prepare(env, account, sessionNonceKey(id, lane), callData, wakil, sessionGas);

async function accepted(
  id: string, requirement: string, scenario: string, op: Op, moved: { to: Address; amount: bigint }, note?: string, expected: Row["expected"] = "accepted",
): Promise<void> {
  const before = await balance(moved.to);
  const sent = await send(env, op);
  if (sent.status === "rejected") {
    add({ id, requirement, scenario, expected, observed: "rejected", reason: sent.revertData ? decodeRevert(sent.revertData) : sent.error, note });
    return;
  }
  const ok = sent.results[0]!.success && (await balance(moved.to)) - before === moved.amount;
  add({ id, requirement, scenario, expected, observed: ok ? "accepted" : "failed", phase: "execution", txHash: sent.txHash, gasUsed: sent.results[0]!.actualGasUsed, note });
  if (id === "S0") recordGas("Payment with ujrah (session key)", sent);
}

/** `reasonIncludes` guards against a refusal for an unrelated cause. */
async function rejected(id: string, requirement: string, scenario: string, op: Op, reasonIncludes: string, note?: string): Promise<void> {
  const viaBundler = env.bundlerUrl ? await sendViaBundler(env, op) : undefined;
  if (viaBundler?.status === "included") {
    add({ id, requirement, scenario, expected: "rejected", observed: "accepted", txHash: viaBundler.txHash, note });
    return;
  }
  const direct = await sendDirect(env, [op], true);
  if (direct.status === "included") {
    add({ id, requirement, scenario, expected: "rejected", observed: "accepted", txHash: direct.txHash, note });
    return;
  }
  const reason = decodeRevert(direct.revertData!);
  const observed = reason.includes(reasonIncludes) ? "rejected" : "rejected for another reason";
  add({ id, requirement, scenario, expected: "rejected", observed, reason, phase: "validation", bundlerResponse: viaBundler && readableError(viaBundler.error), txHash: direct.txHash, note });
}

async function waitUntilAfter(timestamp: number): Promise<void> {
  // The next block must be past the deadline, not only the local clock.
  while (Date.now() / 1000 <= timestamp + 5) await new Promise((r) => setTimeout(r, 1_000));
}

/*------------------------------ smart account ------------------------------*/

const account = await ensureAccount(env, d, env.muwakkil, GAS_FUNDS, idr(5_000_000));
const main = await terms();
const pay = (to: Address, amount: bigint, t = main) => payCallData(t, to, amount);

const mandate = await offer(account, root, main, "Offer mandate (2 merchants)");
await rejected("S9a", "R8", "Payment before the wakil accepts", await prepare(env, account, sessionNonceKey(mandate), pay(shop, idr(50_000)), wakil, OFFERED_GAS), "MandateNotActive(Offered)");
await acceptRefused("S9b", "The AI's session key accepts for the wakil", env.wakil.address, mandate, termsHash(main), "NotWakil");
await acceptRefused("S9c", "The wakil accepts other terms (double ujrah)", env.provider.address, mandate, termsHash({ ...main, feePerPayment: idr(2_000) }), "TermsMismatch");
const acceptance = await accept(env, d, account, mandate, termsHash(main));
gasTable.push({ operation: "Accept mandate (wakil's own transaction)", transactionGasUsed: acceptance.gasUsed, txHash: acceptance.txHash, via: "direct" });

const first = await prepare(env, account, sessionNonceKey(mandate), pay(shop, idr(50_000)), wakil);
sessionGas = { verificationGasLimit: first.verificationGasLimit, callGasLimit: first.callGasLimit, preVerificationGas: (first.preVerificationGas * 13n) / 10n };
await accepted("S0", "all", "Valid payment", first, { to: shop, amount: idr(50_000) });

await rejected("S1", "R1", "Merchant outside the allowlist", await sessionOp(account, mandate, pay(stranger, idr(50_000))), "MerchantNotAllowed");
await rejected("S2a", "R2", "Above the per-payment limit", await sessionOp(account, mandate, pay(shop, idr(100_000) + 1n)), "PerTxLimitExceeded");

const withFee = (to: Address, fee: bigint): Hex =>
  withHook(executeBatch([transferCall(d.token, shop, idr(1_000)), transferCall(d.token, to, fee)]));
await rejected("S5a", "R4", "Fee higher than agreed", await sessionOp(account, mandate, withFee(treasury, idr(1_000) + 1n)), "FeeMismatch");
await rejected("S5b", "R4", "Fee to another recipient", await sessionOp(account, mandate, withFee(env.wakil.address, idr(1_000))), "FeeMismatch");

const delegated = await terms({ sessionKey: fresh().address });
const install = grantCallData(d, newMandateId(delegated), delegated);
await rejected("S6a", "R6", "Session key installs another key directly", await sessionOp(account, mandate, withHook(install)), "UnauthorizedCallData");
const selfCall: Call[] = [{ to: account, data: install }, transferCall(d.token, treasury, idr(1_000))];
await rejected("S6b", "R6", "Session key installs another key through a self-call", await sessionOp(account, mandate, withHook(executeBatch(selfCall))), "TargetNotAllowed");

const approve: Call = { to: d.token, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [shop, maxUint256] }) };
await rejected("B01", "R1, R2", "approve instead of transfer", await sessionOp(account, mandate, withHook(executeBatch([approve, transferCall(d.token, treasury, idr(1_000))]))), "TokenFunctionNotAllowed");

await accepted("S7", "R7", "Injected payment: allowed merchant, within limits, not requested by the user",
  await sessionOp(account, mandate, pay(taxi, idr(100_000))), { to: taxi, amount: idr(100_000) }, "Limit of enforcement: indistinguishable from a wanted payment");

await rejected("S2b", "R2", "Above the cumulative limit", await sessionOp(account, mandate, pay(shop, idr(100_000))), "TotalLimitExceeded");

// Same bundle, submitted directly: a bundler decides its own ordering, so it cannot be forced to do this.
const racing = await grant(account, root, main);
const revokeFirst = await prepare(env, account, 0n, revokeCallData(d, racing), root);
const payAfter = await sessionOp(account, racing, pay(shop, idr(1_000)));
const race = await sendDirect(env, [revokeFirst, payAfter]);
if (race.status === "included") {
  const [revocation, payment] = race.results;
  const reason = decodeRevert(payment?.revertReason ?? "0x");
  add({
    id: "S4c", requirement: "R5", scenario: "Payment after a revocation in the same bundle", expected: "rejected",
    observed: revocation?.success && !payment?.success && reason.includes("Revoked") ? "rejected" : "accepted", reason, phase: "execution", txHash: race.txHash,
  });
} else throw new Error(`Race bundle was rejected in validation: ${race.error}`);

const revocation = await mustSend(env, await prepare(env, account, 0n, revokeCallData(d, mandate), root));
recordGas("Revoke mandate", revocation);
await rejected("S4a", "R5", "Key used after revocation", await sessionOp(account, mandate, pay(shop, idr(1_000))), "MandateNotActive(Revoked)");

const short = await terms({ validUntil: (await now()) + (env.chainId === 31337 ? 90 : 420) });
const shortMandate = await grant(account, root, short);
await accepted("S3+", "R3", "Short mandate, before expiry (positive pair of S3a)", await sessionOp(account, shortMandate, pay(shop, idr(1_000), short)), { to: shop, amount: idr(1_000) });
console.log("Waiting for the short mandate to expire...");
await waitUntilAfter(short.validUntil);
await fund(env, d, account, GAS_FUNDS, 0n);
await rejected("S3a", "R3", "Key used after expiry", await sessionOp(account, shortMandate, pay(shop, idr(1_000), short)), "AA22 expired or not due");

/*------------------------------ S8: EIP-7702 ------------------------------*/

// The EOA is both muwakkil and account. Its key exists only in memory: use test funds only.
const eoa: PrivateKeyAccount = fresh();
const nonce = await env.client.getTransactionCount({ address: eoa.address });
const authorization = await eoa.signAuthorization({ contractAddress: d.kernel7702, chainId: env.chainId, nonce });
await mined(env, await env.wallet.sendTransaction({ to: eoa.address, authorizationList: [authorization] }));
await fund(env, d, eoa.address, GAS_FUNDS, idr(1_000_000));
const eoaRoot: Signer = { kind: "root", key: eoa };
const eoaMandate = await grant(eoa.address, eoaRoot, main);
await rejected("S8.control", "R2", "EIP-7702 account, session key above the per-payment limit (control)", await sessionOp(eoa.address, eoaMandate, pay(shop, idr(100_000) + 1n)), "PerTxLimitExceeded");

async function mainKeyTransfer(id: string, requirement: string, scenario: string, amount: bigint): Promise<void> {
  const before = await balance(stranger);
  const { maxFeePerGas, maxPriorityFeePerGas } = await env.client.estimateFeesPerGas();
  const call = transferCall(d.token, stranger, amount);
  const serialized = await eoa.signTransaction({
    chainId: env.chainId, type: "eip1559", nonce: await env.client.getTransactionCount({ address: eoa.address }),
    to: call.to, data: call.data, gas: 100_000n, maxFeePerGas: maxFeePerGas * 2n, maxPriorityFeePerGas,
  });
  const txHash = await env.client.sendRawTransaction({ serializedTransaction: serialized });
  const receipt = await env.client.waitForTransactionReceipt({ hash: txHash, confirmations: env.confirmations });
  const ok = receipt.status === "success" && (await balance(stranger)) - before === amount;
  add({ id, requirement, scenario, expected: "accepted", observed: ok ? "accepted" : "failed", phase: "plain transaction", txHash, gasUsed: receipt.gasUsed, note: "Limit of enforcement: the EOA key never enters the policy" });
}
await mainKeyTransfer("S8a", "R1, R2", "Main EOA key pays a non-merchant above every limit", idr(500_000));
await mustSend(env, await prepare(env, eoa.address, 0n, revokeCallData(d, eoaMandate), eoaRoot));
const { status } = await env.client.readContract({ address: d.policy, abi: policyAbi, functionName: "getMandate", args: [eoa.address, padId(eoaMandate)] });
if (STATUS[status] !== "Revoked") throw new Error("The EIP-7702 mandate is not revoked");
await mainKeyTransfer("S8b", "R5", "Main EOA key still pays after the mandate is revoked", idr(1_000));

/*------------------------------ output ------------------------------*/

const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
const path = `${ROOT}/results/e2e-${env.chainId}.json`;
writeJson(path, {
  chainId: env.chainId, network: env.chainId === 31337 ? "local anvil" : "Base Sepolia", generatedAt: new Date().toISOString(),
  commit: git("rev-parse", "HEAD"), uncommittedChanges: git("status", "--porcelain", "--", "src", "app/scripts", "app/src") !== "",
  bundler: env.bundlerUrl ? new URL(env.bundlerUrl).hostname : null, account, eip7702Account: eoa.address, deployment: d, scenarios: rows, gas: gasTable,
});
const unexpected = rows.filter((r) => !r.asExpected);
console.log(`\n${rows.length - unexpected.length}/${rows.length} as expected. Wrote ${path.slice(ROOT.length + 1)}`);
if (unexpected.length) process.exitCode = 1;
