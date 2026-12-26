// Signs and submits UserOperations, through a bundler when BUNDLER_URL is set, else directly.
import { type Address, type Hex, BaseError } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { type Fees, type Gas, type Op, type OpResult, buildOp, handleOpsData, hashOp, opResults, opToRpc } from "../src/lib/ops.ts";
import { findRevertData } from "../src/lib/errors.ts";
import { ENTRY_POINT, wrapSessionSignature } from "../src/lib/wakalah.ts";
import type { Env } from "./env.ts";

export type Sent =
  | { status: "included"; via: "bundler" | "direct"; txHash: Hex; txGasUsed: bigint; results: OpResult[] }
  | { status: "rejected"; via: "bundler" | "direct"; error: string; revertData?: Hex; txHash?: Hex };

// Upper bounds; the account pays for gas actually used plus the EntryPoint's unused-gas penalty.
const LOCAL_GAS: Gas = { verificationGasLimit: 900_000n, callGasLimit: 900_000n, preVerificationGas: 120_000n };

class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly data: unknown) { super(message); }
}

export async function bundlerRpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (response.status === 429 && attempt < 10) {
      const seconds = Number(response.headers.get("retry-after")) || 30;
      console.log(`  bundler rate limit, waiting ${seconds}s`);
      await new Promise((r) => setTimeout(r, (seconds + 1) * 1_000));
      continue;
    }
    const body = await response.json() as { result?: T; error?: { code: number; message: string; data?: unknown } };
    if (!response.ok && typeof body.error?.code !== "number") throw new Error(`Bundler HTTP ${response.status}: ${JSON.stringify(body.error)}`);
    if (body.error) throw new RpcError(body.error.code, body.error.message, body.error.data);
    return body.result as T;
  }
}

export async function fees(env: Env): Promise<Fees> {
  if (env.bundlerUrl) {
    try {
      type Price = Record<"fast", { maxFeePerGas: Hex; maxPriorityFeePerGas: Hex }>;
      const { fast } = await bundlerRpc<Price>(env.bundlerUrl, "pimlico_getUserOperationGasPrice", []);
      return { maxFeePerGas: BigInt(fast.maxFeePerGas), maxPriorityFeePerGas: BigInt(fast.maxPriorityFeePerGas) };
    } catch { /* not a Pimlico-compatible bundler: use the node's estimate */ }
  }
  const estimate = await env.client.estimateFeesPerGas();
  return { maxFeePerGas: estimate.maxFeePerGas * 2n, maxPriorityFeePerGas: estimate.maxPriorityFeePerGas };
}

export type Signer = { kind: "root" | "session"; key: PrivateKeyAccount };

export async function signOp(env: Env, op: Op, signer: Signer): Promise<Op> {
  const signature = await signer.key.sign({ hash: hashOp(env.chainId, op) });
  return { ...op, signature: signer.kind === "session" ? wrapSessionSignature(signature) : signature };
}

/** Bundler gas estimate with headroom. Only valid for UserOps the policy accepts. */
export async function estimateGas(env: Env, op: Op, signer: Signer): Promise<Gas> {
  if (!env.bundlerUrl) return LOCAL_GAS;
  const probe = await signOp(env, op, signer);
  const e = await bundlerRpc<Record<keyof Gas, Hex>>(env.bundlerUrl, "eth_estimateUserOperationGas", [opToRpc(probe), ENTRY_POINT]);
  return {
    verificationGasLimit: (BigInt(e.verificationGasLimit) * 13n) / 10n,
    callGasLimit: (BigInt(e.callGasLimit) * 13n) / 10n,
    preVerificationGas: (BigInt(e.preVerificationGas) * 12n) / 10n,
  };
}

export async function prepare(
  env: Env, sender: Address, nonceKey: bigint, callData: Hex, signer: Signer, gas?: Gas,
): Promise<Op> {
  const draft = await buildOp(env.client, sender, nonceKey, callData, gas ?? LOCAL_GAS, await fees(env));
  if (!gas) Object.assign(draft, await estimateGas(env, draft, signer));
  return signOp(env, draft, signer);
}

export async function sendViaBundler(env: Env, op: Op, timeoutMs = 300_000): Promise<Sent> {
  let hash: Hex;
  try {
    hash = await bundlerRpc<Hex>(env.bundlerUrl!, "eth_sendUserOperation", [opToRpc(op), ENTRY_POINT]);
  } catch (e) {
    // Only a failed validation counts as a refusal. Anything else (rate limit, outage) must stop the run.
    if (!(e instanceof RpcError) || !/AA\d\d|revert/i.test(e.message)) throw e;
    return { status: "rejected", via: "bundler", error: e.message, revertData: findRevertData(`${e.message} ${JSON.stringify(e.data)}`) };
  }
  for (const end = Date.now() + timeoutMs; Date.now() < end; await new Promise((r) => setTimeout(r, env.chainId === 31337 ? 500 : 4_000))) {
    const found = await bundlerRpc<{ receipt: { transactionHash: Hex } } | null>(env.bundlerUrl!, "eth_getUserOperationReceipt", [hash]);
    if (found) return included(env, found.receipt.transactionHash, "bundler", hash);
  }
  throw new Error(`Bundler accepted ${hash} but no receipt appeared within ${timeoutMs / 1000}s`);
}

/**
 * Calls EntryPoint.handleOps from the relayer EOA. With `forceOnChain`, a bundle that is going to revert is
 * still mined, so that the rejection itself has a transaction hash.
 */
export async function sendDirect(env: Env, ops: Op[], forceOnChain = false): Promise<Sent> {
  const data = handleOpsData(ops, env.relayer.address);
  const request = { account: env.relayer.address, to: ENTRY_POINT, data } as const;
  let rejection: { error: string; revertData?: Hex } | undefined;
  try {
    await env.client.call(request);
  } catch (e) {
    if (!(e instanceof BaseError)) throw e;
    const raw = e.walk((x) => typeof (x as { data?: unknown }).data === "string") as { data?: Hex } | null;
    const revertData = raw?.data ?? findRevertData(e.message);
    if (!revertData) throw e; // not a contract rejection: do not report it as one
    rejection = { error: e.shortMessage, revertData };
    if (!forceOnChain) return { status: "rejected", via: "direct", ...rejection };
  }
  const gas = ops.reduce((sum, o) => sum + o.verificationGasLimit + o.callGasLimit + o.preVerificationGas, 200_000n);
  const txHash = await env.wallet.sendTransaction({ to: ENTRY_POINT, data, gas });
  if (rejection) {
    const receipt = await env.client.waitForTransactionReceipt({ hash: txHash, confirmations: env.confirmations });
    if (receipt.status !== "reverted") throw new Error(`Simulation was rejected but ${txHash} succeeded`);
    return { status: "rejected", via: "direct", ...rejection, txHash };
  }
  return included(env, txHash, "direct");
}

async function included(env: Env, txHash: Hex, via: "bundler" | "direct", only?: Hex): Promise<Sent> {
  const receipt = await env.client.waitForTransactionReceipt({ hash: txHash, confirmations: env.confirmations });
  if (receipt.status !== "success") throw new Error(`Transaction ${txHash} reverted unexpectedly`);
  const results = opResults(receipt).filter((r) => !only || r.userOpHash === only);
  return { status: "included", via, txHash, txGasUsed: receipt.gasUsed, results };
}

export const send = (env: Env, op: Op): Promise<Sent> => (env.bundlerUrl ? sendViaBundler(env, op) : sendDirect(env, [op]));

/** Throws unless the UserOp was included and its execution succeeded. */
export async function mustSend(env: Env, op: Op): Promise<Extract<Sent, { status: "included" }>> {
  const sent = await send(env, op);
  if (sent.status === "rejected") throw new Error(`Rejected: ${sent.error} ${sent.revertData ?? ""}`);
  if (!sent.results.every((r) => r.success)) throw new Error(`Execution failed in ${sent.txHash}: ${sent.results[0]?.revertReason}`);
  return sent;
}
