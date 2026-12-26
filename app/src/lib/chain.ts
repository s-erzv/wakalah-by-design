// Browser side: reads through VITE_RPC_URL, signs only through the user's wallet. No private keys here.
import {
  type Address, type EIP1193Provider, type Hex, createPublicClient, createWalletClient, custom, getAddress, http, parseEther, parseEventLogs,
} from "viem";
import { entryPoint09Abi } from "viem/account-abstraction";
import { anvil, baseSepolia } from "viem/chains";
import { type Deployment, ENTRY_POINT, factoryAbi, mandateIdFromNonce, padId, policyAbi, rootPackages, STATUS, tokenAbi } from "./wakalah.ts";
import { buildOp, handleOpsData, hashOp, opResults } from "./ops.ts";
import { decodeRevert } from "./errors.ts";

declare global { interface Window { ethereum?: EIP1193Provider } }

const deployments = Object.values(import.meta.glob<Deployment>("../../../deployments/*.json", { eager: true, import: "default" }));
const chains = [anvil, baseSepolia];

export const rpcUrl: string = import.meta.env.VITE_RPC_URL || "http://127.0.0.1:8545";
export const client = createPublicClient({ transport: http(rpcUrl), pollingInterval: 1_000 });

export type Session = { owner: Address; account: Address; deployed: boolean; d: Deployment };

export async function loadDeployment(): Promise<Deployment> {
  const chainId = await client.getChainId().catch(() => { throw new Error(`No answer from the RPC at ${new URL(rpcUrl).origin}`); });
  if (!chains.some((c) => c.id === chainId)) throw new Error(`Chain ${chainId} is not an allowed testnet`);
  const d = deployments.find((x) => x.chainId === chainId);
  if (!d) throw new Error(`No deployment file for chain ${chainId}`);
  return d;
}

function wallet(owner: Address, chainId: number) {
  if (!window.ethereum) throw new Error("No browser wallet found");
  return createWalletClient({ account: owner, chain: chains.find((c) => c.id === chainId)!, transport: custom(window.ethereum) });
}

export async function connect(): Promise<Session> {
  if (!window.ethereum) throw new Error("No browser wallet found. Install one and add the test network.");
  const d = await loadDeployment();
  const [first] = await window.ethereum.request({ method: "eth_requestAccounts" });
  if (!first) throw new Error("The wallet returned no account");
  const owner = getAddress(first);
  const w = wallet(owner, d.chainId);
  if ((await w.getChainId()) !== d.chainId) await w.switchChain({ id: d.chainId });
  const account = await client.readContract({
    address: d.kernelFactory, abi: factoryAbi, functionName: "getAddress", args: [rootPackages(d, owner), 0n],
  });
  return { owner, account, deployed: ((await client.getCode({ address: account })) ?? "0x") !== "0x", d };
}

async function mined(hash: Hex): Promise<Hex> {
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`Transaction ${hash} reverted`);
  return hash;
}

export async function createAccount({ owner, d }: Session): Promise<Hex> {
  return mined(await wallet(owner, d.chainId).writeContract({
    address: d.kernelFactory, abi: factoryAbi, functionName: "deploy", args: [rootPackages(d, owner), 0n],
  }));
}

export async function fundAccount({ owner, account, d }: Session): Promise<void> {
  const w = wallet(owner, d.chainId);
  await mined(await w.sendTransaction({ to: account, value: parseEther("0.003") }));
  await mined(await w.writeContract({ address: d.token, abi: tokenAbi, functionName: "mint", args: [account, 100_000_000n] }));
}

/** The muwakkil signs the UserOp hash in the wallet, then submits it from the same wallet, without a bundler. */
export async function sendRootOp({ owner, account, d }: Session, callData: Hex, callGasLimit: bigint): Promise<Hex> {
  const estimate = await client.estimateFeesPerGas();
  const op = await buildOp(client, account, 0n, callData,
    { verificationGasLimit: 200_000n, callGasLimit, preVerificationGas: 60_000n },
    { maxFeePerGas: estimate.maxFeePerGas * 2n, maxPriorityFeePerGas: estimate.maxPriorityFeePerGas });
  const w = wallet(owner, d.chainId);
  op.signature = await w.signMessage({ message: { raw: hashOp(d.chainId, op) } });
  const hash = await w.sendTransaction({ to: ENTRY_POINT, data: handleOpsData([op], owner), gas: callGasLimit + 400_000n });
  const receipt = await client.waitForTransactionReceipt({ hash });
  const [result] = opResults(receipt);
  if (receipt.status !== "success" || !result) throw new Error(`Rejected by the EntryPoint, tx ${hash}`);
  if (!result.success) throw new Error(`Execution failed: ${decodeRevert(result.revertReason ?? "0x")}, tx ${hash}`);
  return hash;
}

export async function balances({ account, d }: Session): Promise<{ eth: bigint; idr: bigint }> {
  const [eth, idr] = await Promise.all([
    client.getBalance({ address: account }),
    client.readContract({ address: d.token, abi: tokenAbi, functionName: "balanceOf", args: [account] }),
  ]);
  return { eth, idr };
}

async function accountEvents({ account, d }: Session) {
  const latest = await client.getBlockNumber();
  const events = policyAbi.filter((x) => x.type === "event");
  const logs = [];
  const step = 9_000n; // public RPCs cap the range of eth_getLogs
  for (let from = BigInt(d.fromBlock); from <= latest; from += step) {
    const to = from + step - 1n;
    logs.push(...await client.getLogs({ address: d.policy, events, fromBlock: from, toBlock: to < latest ? to : latest, strict: true }));
  }
  return logs.filter((l) => l.args.account.toLowerCase() === account.toLowerCase());
}
type PolicyLog = Awaited<ReturnType<typeof accountEvents>>[number];

export async function mandates(s: Session) {
  const granted = (await accountEvents(s)).filter((l) => l.eventName === "MandateGranted");
  const now = Number((await client.getBlock()).timestamp);
  return Promise.all(granted.reverse().map(async (l) => {
    const id = l.args.mandateId.slice(0, 10) as Hex;
    const state = await client.readContract({ address: s.d.policy, abi: policyAbi, functionName: "getMandate", args: [s.account, padId(id)] });
    const onChain = STATUS[state.status];
    const status = onChain === "Revoked" ? onChain : onChain !== "Active" ? "Waiting for wakil" : now > state.validUntil ? "Expired" : now < state.validAfter ? "Not yet valid" : "Active";
    return { id, terms: l.args.terms, state, status } as const;
  }));
}
export type MandateView = Awaited<ReturnType<typeof mandates>>[number];

export type AuditRow = { log: PolicyLog; mandateId: Hex; time: number; sessionKey?: Address; origin?: "session key" | "not the session key" };

/**
 * The account owner can make the policy emit a payment event by calling it directly. For each payment, the
 * EntryPoint's own event for the same UserOp hash shows whether the mandate's key authorised it.
 */
export async function auditLog(s: Session): Promise<AuditRow[]> {
  const logs = await accountEvents(s);
  const times = new Map<bigint, Promise<number>>();
  const time = (block: bigint) => {
    if (!times.has(block)) times.set(block, client.getBlock({ blockNumber: block }).then((b) => Number(b.timestamp)));
    return times.get(block)!;
  };
  const rows = await Promise.all(logs.map(async (log): Promise<AuditRow> => {
    const mandateId = log.args.mandateId.slice(0, 10) as Hex;
    let origin: AuditRow["origin"];
    if (log.eventName === "MandatePayment") {
      const { userOpHash } = log.args;
      const receipt = await client.getTransactionReceipt({ hash: log.transactionHash });
      const op = parseEventLogs({ abi: entryPoint09Abi, eventName: "UserOperationEvent", logs: receipt.logs })
        .find((e) => e.address.toLowerCase() === ENTRY_POINT.toLowerCase() && e.args.userOpHash === userOpHash);
      origin = op && mandateIdFromNonce(op.args.nonce) === mandateId ? "session key" : "not the session key";
    }
    return { log, mandateId, sessionKey: "sessionKey" in log.args ? log.args.sessionKey : undefined, time: await time(log.blockNumber), origin };
  }));
  return rows.reverse();
}
