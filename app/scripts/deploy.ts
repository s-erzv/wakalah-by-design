// Deploys the stack with CREATE2, so addresses depend only on the bytecode. Safe to run again.
import { readFileSync } from "node:fs";
import { type Address, type Hex, concat, encodeAbiParameters, getContractAddress, zeroHash } from "viem";
import { ENTRY_POINT, type Deployment } from "../src/lib/wakalah.ts";
import { ROOT, connect, saveDeployment } from "./env.ts";

const CREATE2_DEPLOYER: Address = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const env = await connect();
const hasCode = async (address: Address) => ((await env.client.getCode({ address })) ?? "0x") !== "0x";

async function send(data: Hex): Promise<void> {
  const hash = await env.wallet.sendTransaction({ to: CREATE2_DEPLOYER, data });
  const receipt = await env.client.waitForTransactionReceipt({ hash, confirmations: env.confirmations });
  if (receipt.status !== "success") throw new Error(`Deployment transaction ${hash} reverted`);
}

async function deploy(name: string, args: Address[] = []): Promise<Address> {
  const artifact = JSON.parse(readFileSync(`${ROOT}/out/${name}.sol/${name}.json`, "utf8")) as { bytecode: { object: Hex } };
  const encoded = args.length ? encodeAbiParameters(args.map(() => ({ type: "address" })), args) : "0x";
  const bytecode = concat([artifact.bytecode.object, encoded]);
  const address = getContractAddress({ opcode: "CREATE2", from: CREATE2_DEPLOYER, salt: zeroHash, bytecode });
  const existed = await hasCode(address);
  if (!existed) await send(concat([zeroHash, bytecode]));
  if (!(await hasCode(address))) throw new Error(`${name} was not deployed`);
  console.log(`${name.padEnd(22)} ${address} ${existed ? "(already deployed)" : ""}`);
  return address;
}

const fromBlock = Number(await env.client.getBlockNumber());
if (!(await hasCode(ENTRY_POINT))) {
  if (env.chainId !== 31337) throw new Error("EntryPoint v0.9 is missing on this chain");
  // Local chain: canonical EntryPoint initcode (salt included), as shipped in Kernel's tests.
  const source = readFileSync(`${ROOT}/lib/kernel/test/utils/EntryPointLib.sol`, "utf8");
  await send(`0x${source.match(/hex"([0-9a-f]+)"/)![1]}`);
}
if (!(await hasCode(ENTRY_POINT))) throw new Error("EntryPoint v0.9 is not at its canonical address");
console.log(`${"EntryPoint v0.9".padEnd(22)} ${ENTRY_POINT}`);

const uups = await deploy("KernelUUPS", [ENTRY_POINT]);
const immutableEcdsa = await deploy("KernelImmutableECDSA", [ENTRY_POINT]);
const deployment: Deployment = {
  chainId: env.chainId,
  entryPoint: ENTRY_POINT,
  kernelFactory: await deploy("KernelFactory", [uups, immutableEcdsa]),
  kernel7702: await deploy("Kernel7702", [ENTRY_POINT]),
  rootValidator: await deploy("ECDSAValidator"),
  sessionSigner: await deploy("ECDSASigner"),
  policy: await deploy("WakalahPolicy", [ENTRY_POINT]),
  token: await deploy("MockIDR"),
  fromBlock,
};
saveDeployment(deployment);
console.log(`Saved deployments/${env.chainId}.json`);
