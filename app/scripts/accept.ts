// Wakil accepts an offered mandate, naming the hash of the terms it agrees to.
// pnpm accept --account 0x.. --mandate 0x.. --terms-hash 0x..
import { type Address, type Hex, getAddress } from "viem";
import { accept } from "./account.ts";
import { connect, flag, flags, loadDeployment } from "./env.ts";

const f = flags();
const env = await connect();
const { txHash } = await accept(env, loadDeployment(env.chainId), getAddress(flag(f, "account") as Address), flag(f, "mandate") as Hex, flag(f, "terms-hash") as Hex);
console.log(`Mandate ${flag(f, "mandate")} accepted\ntx ${txHash}`);
