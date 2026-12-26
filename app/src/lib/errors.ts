// Turns revert bytes into a readable reason, unwrapping the EntryPoint's FailedOpWithRevert.
import { type Hex, decodeErrorResult, hexToString } from "viem";
import { STATUS, errorsAbi } from "./wakalah.ts";

export function decodeRevert(data: Hex): string {
  if (data === "0x") return "";
  if (data === "0xffffffff") return "isValidSignature = 0xffffffff";
  try {
    const { errorName, args } = decodeErrorResult({ abi: errorsAbi, data });
    if (errorName === "FailedOpWithRevert") return `${args[1]}: ${decodeRevert(args[2])}`;
    if (errorName === "FailedOp") return args[1];
    if (errorName === "MandateNotActive") return `MandateNotActive(${STATUS[args[1]]})`;
    if (errorName === "MandateNotOffered") return `MandateNotOffered(${STATUS[args[1]]})`;
    return `${errorName}(${(args ?? []).map(String).join(", ")})`;
  } catch {
    return `unknown error ${data.slice(0, 74)}`;
  }
}

/** Finds revert bytes inside a bundler's or node's error text. */
export function findRevertData(text: string): Hex | undefined {
  return text.match(/0x(?:65c8fd4d|220266b6)[0-9a-fA-F]+/)?.[0] as Hex | undefined;
}

/** Decodes the inner revert bytes that bundlers append to their message ("AA23 reverted 0x..."). */
export const readableError = (text: string): string => text.replace(/reverted (0x[0-9a-fA-F]{8,})/, (_, hex: Hex) => `reverted: ${decodeRevert(hex)}`);

export const categoryName = (hex: Hex): string => hexToString(hex, { size: 32 });
