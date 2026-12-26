// Creates and funds the muwakkil's smart account.
import { type Address, type Hex, formatEther } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { type Deployment, factoryAbi, padId, policyAbi, rootPackages, tokenAbi } from "../src/lib/wakalah.ts";
import type { Env } from "./env.ts";

export const accountAddress = (env: Env, d: Deployment, owner: Address): Promise<Address> =>
  env.client.readContract({ address: d.kernelFactory, abi: factoryAbi, functionName: "getAddress", args: [rootPackages(d, owner), 0n] });

export async function ensureAccount(
  env: Env, d: Deployment, owner: PrivateKeyAccount, minEth: bigint, minTokens: bigint,
): Promise<Address> {
  const args = [rootPackages(d, owner.address), 0n] as const;
  const account = await accountAddress(env, d, owner.address);
  if (((await env.client.getCode({ address: account })) ?? "0x") === "0x") {
    await mined(env, await env.wallet.writeContract({ address: d.kernelFactory, abi: factoryAbi, functionName: "deploy", args }));
    console.log(`Created smart account ${account}`);
  }
  await fund(env, d, account, minEth, minTokens);
  return account;
}

export async function fund(env: Env, d: Deployment, account: Address, minEth: bigint, minTokens: bigint): Promise<void> {
  const eth = await env.client.getBalance({ address: account });
  if (eth < minEth) {
    await mined(env, await env.wallet.sendTransaction({ to: account, value: minEth - eth }));
    console.log(`Funded ${account} with ${formatEther(minEth - eth)} test ETH for gas`);
  }
  const tokens = await env.client.readContract({ address: d.token, abi: tokenAbi, functionName: "balanceOf", args: [account] });
  if (tokens < minTokens) {
    const args = [account, minTokens - tokens] as const;
    await mined(env, await env.wallet.writeContract({ address: d.token, abi: tokenAbi, functionName: "mint", args }));
  }
}

/**
 * The wakil accepts the offer from its own address and pays the gas itself. The hash is read from the chain;
 * the caller compares it with the terms it agreed to.
 */
export async function accept(env: Env, d: Deployment, account: Address, id: Hex, agreed: Hex): Promise<{ txHash: Hex; gasUsed: bigint }> {
  const { maxFeePerGas = 0n } = await env.client.estimateFeesPerGas();
  const minEth = maxFeePerGas * 2n * 150_000n;
  const eth = await env.client.getBalance({ address: env.provider.address });
  if (eth < minEth) await mined(env, await env.wallet.sendTransaction({ to: env.provider.address, value: minEth * 4n }));
  const txHash = await env.wallet.writeContract({
    account: env.provider, address: d.policy, abi: policyAbi, functionName: "accept", args: [account, padId(id), agreed],
  });
  const receipt = await env.client.waitForTransactionReceipt({ hash: txHash, confirmations: env.confirmations });
  if (receipt.status !== "success") throw new Error(`Acceptance ${txHash} reverted`);
  return { txHash, gasUsed: receipt.gasUsed };
}

export async function mined(env: Env, hash: `0x${string}`): Promise<void> {
  const receipt = await env.client.waitForTransactionReceipt({ hash, confirmations: env.confirmations });
  if (receipt.status !== "success") throw new Error(`Transaction ${hash} reverted`);
}
