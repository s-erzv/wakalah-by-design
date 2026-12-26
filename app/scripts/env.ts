// Shared setup for command-line scripts. Testnets only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Hex, createPublicClient, createWalletClient, defineChain, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { ALLOWED_CHAINS, type Deployment } from "../src/lib/wakalah.ts";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}. Copy .env.example to .env and fill it in.`);
  return value;
}

const anvil = defineChain({
  id: 31337, name: "Anvil", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } },
});

export async function connect() {
  const rpcUrl = required("RPC_URL");
  const chainId = await createPublicClient({ transport: http(rpcUrl) }).getChainId();
  if (!ALLOWED_CHAINS.includes(chainId)) {
    throw new Error(`Refusing to run on chain ${chainId}: only anvil (31337) and Base Sepolia (84532) are allowed.`);
  }
  const chain = chainId === baseSepolia.id ? baseSepolia : anvil;
  const pollingInterval = chainId === 31337 ? 200 : 1_500;
  const client = createPublicClient({ chain, transport: http(rpcUrl), pollingInterval });
  const relayer = privateKeyToAccount(required("RELAYER_PRIVATE_KEY") as Hex);
  return {
    chainId, client, rpcUrl, relayer,
    // Public RPCs are load balanced: waiting a few blocks avoids reading state from before the transaction.
    confirmations: chainId === 31337 ? 1 : 3,
    wallet: createWalletClient({ chain, transport: http(rpcUrl), account: relayer, pollingInterval }),
    muwakkil: privateKeyToAccount(required("MUWAKKIL_PRIVATE_KEY") as Hex),
    provider: privateKeyToAccount(required("WAKIL_PRIVATE_KEY") as Hex),
    wakil: privateKeyToAccount(required("WAKIL_SESSION_PRIVATE_KEY") as Hex),
    bundlerUrl: process.env.BUNDLER_URL || undefined,
  };
}
export type Env = Awaited<ReturnType<typeof connect>>;

const deploymentPath = (chainId: number) => `${ROOT}/deployments/${chainId}.json`;

export function loadDeployment(chainId: number): Deployment {
  const path = deploymentPath(chainId);
  if (!existsSync(path)) throw new Error(`No deployment for chain ${chainId}. Run "pnpm deploy" first.`);
  return JSON.parse(readFileSync(path, "utf8")) as Deployment;
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
}

export const saveDeployment = (d: Deployment) => writeJson(deploymentPath(d.chainId), d);

/** `--name value` pairs. */
export function flags(): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 2; i < process.argv.length; i += 2) {
    const [name, value] = [process.argv[i], process.argv[i + 1]];
    if (!name?.startsWith("--") || value === undefined) throw new Error(`Expected --name value, got ${name}`);
    out[name.slice(2)] = value;
  }
  return out;
}

export function flag(all: Record<string, string>, name: string, fallback?: string): string {
  const value = all[name] ?? fallback;
  if (value === undefined) throw new Error(`Missing --${name}`);
  return value;
}
