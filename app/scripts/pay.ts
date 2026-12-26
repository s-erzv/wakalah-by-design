// Simulated agent of the wakil: pays a merchant with the session key. No LLM is involved.
// pnpm pay --account 0x.. --mandate 0x.. --to 0x.. --amount 50000
import { type Hex, getAddress, parseUnits } from "viem";
import { decodeRevert, readableError } from "../src/lib/errors.ts";
import { padId, payCallData, policyAbi, sessionNonceKey } from "../src/lib/wakalah.ts";
import { connect, flag, flags, loadDeployment } from "./env.ts";
import { send, prepare } from "./send.ts";

const f = flags();
const env = await connect();
const id = flag(f, "mandate") as Hex;
const account = getAddress(flag(f, "account"));
const mandate = await env.client.readContract({
  address: loadDeployment(env.chainId).policy, abi: policyAbi, functionName: "getMandate", args: [account, padId(id)],
});
const callData = payCallData(mandate, getAddress(flag(f, "to")), parseUnits(flag(f, "amount"), 2));
// Fixed gas limits: an estimate would already fail for a payment the policy refuses.
const gas = { verificationGasLimit: 500_000n, callGasLimit: 400_000n, preVerificationGas: 150_000n };
const sent = await send(env, await prepare(env, account, sessionNonceKey(id), callData, { kind: "session", key: env.wakil }, gas));
if (sent.status === "rejected") {
  console.log(`REJECTED: ${sent.revertData ? decodeRevert(sent.revertData) : readableError(sent.error)}`);
  process.exitCode = 1;
} else {
  const [result] = sent.results;
  console.log(result?.success ? `PAID, tx ${sent.txHash}` : `FAILED in execution: ${decodeRevert(result?.revertReason ?? "0x")}, tx ${sent.txHash}`);
  if (!result?.success) process.exitCode = 1;
}
