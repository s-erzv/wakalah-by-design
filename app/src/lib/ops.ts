// Building, hashing and submitting UserOperations for EntryPoint v0.9.
import { type Address, type Hex, type PublicClient, encodeFunctionData, numberToHex, parseEventLogs, type TransactionReceipt } from "viem";
import { entryPoint09Abi, getUserOperationHash, toPackedUserOperation, type UserOperation } from "viem/account-abstraction";
import { ENTRY_POINT } from "./wakalah.ts";

export type Op = UserOperation<"0.9">;
export type Gas = { verificationGasLimit: bigint; callGasLimit: bigint; preVerificationGas: bigint };
export type Fees = { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint };

export async function buildOp(
  client: Pick<PublicClient, "readContract">, sender: Address, nonceKey: bigint, callData: Hex, gas: Gas, fees: Fees,
): Promise<Op> {
  const nonce = await client.readContract({
    address: ENTRY_POINT, abi: entryPoint09Abi, functionName: "getNonce", args: [sender, nonceKey],
  });
  return { sender, nonce, callData, ...gas, ...fees, signature: "0x" };
}

export const hashOp = (chainId: number, op: Op): Hex =>
  getUserOperationHash({ chainId, entryPointAddress: ENTRY_POINT, entryPointVersion: "0.9", userOperation: op });

/** Calldata for submitting without a bundler. The sender of the transaction must be a plain EOA. */
export const handleOpsData = (ops: Op[], beneficiary: Address): Hex =>
  encodeFunctionData({
    abi: entryPoint09Abi, functionName: "handleOps", args: [ops.map((op) => toPackedUserOperation(op)), beneficiary],
  });

export function opToRpc(op: Op): Record<string, Hex> {
  return {
    sender: op.sender, nonce: numberToHex(op.nonce), callData: op.callData, signature: op.signature,
    callGasLimit: numberToHex(op.callGasLimit), verificationGasLimit: numberToHex(op.verificationGasLimit),
    preVerificationGas: numberToHex(op.preVerificationGas), maxFeePerGas: numberToHex(op.maxFeePerGas),
    maxPriorityFeePerGas: numberToHex(op.maxPriorityFeePerGas),
  };
}

export type OpResult = { userOpHash: Hex; success: boolean; actualGasUsed: bigint; actualGasCost: bigint; revertReason?: Hex };

/** What the EntryPoint itself reported for each UserOp in a transaction. */
export function opResults(receipt: TransactionReceipt): OpResult[] {
  const logs = parseEventLogs({ abi: entryPoint09Abi, logs: receipt.logs });
  const reasons = new Map<Hex, Hex>();
  for (const l of logs) if (l.eventName === "UserOperationRevertReason") reasons.set(l.args.userOpHash, l.args.revertReason);
  return logs.flatMap((l) =>
    l.eventName !== "UserOperationEvent" ? [] : [{
      userOpHash: l.args.userOpHash, success: l.args.success, actualGasUsed: l.args.actualGasUsed,
      actualGasCost: l.args.actualGasCost, revertReason: reasons.get(l.args.userOpHash),
    }]);
}
