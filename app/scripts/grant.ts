// Muwakkil offers a mandate. The wakil then accepts it with `pnpm accept`; until then no payment is possible.
// pnpm grant --merchants groceries=0x..,transport=0x.. --fee-recipient 0x.. [--fee 1000] [--per-tx 100000]
//            [--total 250000] [--count 5] [--days 7] [--gas-budget 0.01]
import { type Address, getAddress, parseEther, parseUnits } from "viem";
import { type Terms, category, grantCallData, newMandateId, termsHash } from "../src/lib/wakalah.ts";
import { ensureAccount } from "./account.ts";
import { connect, flag, flags, loadDeployment } from "./env.ts";
import { mustSend, prepare } from "./send.ts";

const f = flags();
const env = await connect();
const d = loadDeployment(env.chainId);
const now = Number((await env.client.getBlock()).timestamp);
const idr = (name: string, fallback: string) => parseUnits(flag(f, name, fallback), 2);
const terms: Terms = {
  token: d.token,
  wakil: env.provider.address,
  sessionKey: env.wakil.address,
  feeRecipient: getAddress(flag(f, "fee-recipient")),
  feePerPayment: idr("fee", "1000"),
  perTxLimit: idr("per-tx", "100000"),
  totalLimit: idr("total", "250000"),
  maxPayments: Number(flag(f, "count", "5")),
  validAfter: now - 60,
  validUntil: now + Math.round(Number(flag(f, "days", "7")) * 86_400),
  gasBudget: parseEther(flag(f, "gas-budget", "0.01")),
  merchants: flag(f, "merchants").split(",").map((entry) => {
    const [name, account] = entry.split("=");
    return { account: getAddress(account as Address), category: category(name!) };
  }),
};
const account = await ensureAccount(env, d, env.muwakkil, parseEther("0.002"), parseUnits("1000000", 2));
const id = newMandateId(terms);
const sent = await mustSend(env, await prepare(env, account, 0n, grantCallData(d, id, terms), { kind: "root", key: env.muwakkil }));
console.log(`Mandate ${id} offered on account ${account}\ntx ${sent.txHash}\nWakil accepts with: pnpm accept --account ${account} --mandate ${id} --terms-hash ${termsHash(terms)}`);
