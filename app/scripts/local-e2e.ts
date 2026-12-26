// Starts anvil and the Alto bundler, deploys the stack, runs the scenarios, then stops both.
// --keep leaves them running for the dashboard; --no-scenarios only deploys.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { openSync } from "node:fs";
import { ENTRY_POINT } from "../src/lib/wakalah.ts";
import { ROOT } from "./env.ts";

const APP = `${ROOT}/app`;
const RPC_URL = "http://127.0.0.1:8545";
const BUNDLER_URL = "http://127.0.0.1:4337";
// anvil's public default keys: worthless, and valid on the local chain only.
const mnemonicKey = (index: number) =>
  execFileSync("cast", ["wallet", "private-key", "test test test test test test test test test test test junk", String(index)], { encoding: "utf8" }).trim();
const env = {
  ...process.env, RPC_URL, BUNDLER_URL,
  RELAYER_PRIVATE_KEY: mnemonicKey(0), MUWAKKIL_PRIVATE_KEY: mnemonicKey(1), WAKIL_SESSION_PRIVATE_KEY: mnemonicKey(2),
  WAKIL_PRIVATE_KEY: mnemonicKey(5),
};

const children: ChildProcess[] = [];
function start(name: string, command: string, args: string[]): void {
  const log = openSync(`${ROOT}/cache/${name}.log`, "w");
  children.push(spawn(command, args, { cwd: APP, stdio: ["ignore", log, log], env }));
}
const stop = () => children.forEach((c) => c.kill());
process.on("exit", stop);
process.on("SIGINT", () => process.exit(130));

async function waitFor(url: string, method: string): Promise<void> {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }) });
      if (((await r.json()) as { result?: unknown }).result) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} did not start; see cache/*.log`);
}
const run = (script: string) => execFileSync("pnpm", ["exec", "tsx", `scripts/${script}.ts`], { cwd: APP, stdio: "inherit", env });

execFileSync("forge", ["build", "--skip", "test"], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
start("anvil", "anvil", ["--hardfork", "prague", "--block-time", "1", "--steps-tracing"]);
await waitFor(RPC_URL, "eth_chainId");
run("deploy");
// Safe mode is off: Alto 0.0.21 cannot decode the EntryPoint v0.9 simulation result there ("Encoded error
// signature 0x99410554 not found", DelegateAndRevert). check-7562.ts covers the validation rules instead.
start("alto", `${APP}/node_modules/.bin/alto`, [
  "--entrypoints", ENTRY_POINT, "--rpc-url", RPC_URL, "--port", "4337", "--executor-private-keys", mnemonicKey(3),
  "--utility-private-key", mnemonicKey(4), "--deploy-simulations-contract", "true", "--safe-mode", "false",
  "--log-level", "info", "--block-time", "1000", "--min-executor-balance", "0",
]);
await waitFor(BUNDLER_URL, "eth_supportedEntryPoints");
if (!process.argv.includes("--no-scenarios")) {
  run("scenarios");
  run("check-7562");
}
if (process.argv.includes("--keep")) {
  console.log("anvil and Alto are still running. Press Ctrl+C to stop them.");
  await new Promise(() => {});
}
process.exit(0);
