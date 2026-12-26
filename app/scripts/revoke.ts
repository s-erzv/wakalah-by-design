// Muwakkil revokes a mandate. pnpm revoke --mandate 0x..
import type { Hex } from "viem";
import { revokeCallData } from "../src/lib/wakalah.ts";
import { accountAddress } from "./account.ts";
import { connect, flag, flags, loadDeployment } from "./env.ts";
import { mustSend, prepare } from "./send.ts";

const env = await connect();
const d = loadDeployment(env.chainId);
const id = flag(flags(), "mandate") as Hex;
const account = await accountAddress(env, d, env.muwakkil.address);
const sent = await mustSend(env, await prepare(env, account, 0n, revokeCallData(d, id), { kind: "root", key: env.muwakkil }));
console.log(`Mandate ${id} revoked, tx ${sent.txHash}`);
