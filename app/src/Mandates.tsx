import { useState, type FormEvent } from "react";
import { getAddress, isAddress, parseEther, parseUnits } from "viem";
import { auditLog, client, mandates, sendRootOp, type MandateView, type Session } from "./lib/chain.ts";
import { categoryName } from "./lib/errors.ts";
import { type Terms, category, grantCallData, newMandateId, revokeCallData, termsHash } from "./lib/wakalah.ts";
import { Hash, Note, Section, Table, Tag, date, idr, useAction, useLoad } from "./ui.tsx";

const Field = ({ label, name, value, type = "text" }: { label: string; name: string; value?: string; type?: string }) => (
  <label className="block text-sm"><span className="mb-1 block text-stone-700">{label}</span>
    <input className="field" name={name} type={type} defaultValue={value} min={type === "number" ? 0 : undefined} step="any" required autoComplete="off" />
  </label>
);

export function Grant({ session }: { session: Session }) {
  const [rows, setRows] = useState([0]);
  const { busy, run, note } = useAction();

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name)).trim();
    const address = (name: string, label: string) => {
      if (!isAddress(text(name))) throw new Error(`${label} is not a valid address`);
      return getAddress(text(name));
    };
    void run(async () => {
      const now = Number((await client.getBlock()).timestamp);
      const terms: Terms = {
        token: session.d.token, wakil: address("wakil", "Wakil"), sessionKey: address("sessionKey", "Session key"), feeRecipient: address("feeRecipient", "Ujrah recipient"),
        feePerPayment: parseUnits(text("fee"), 2), perTxLimit: parseUnits(text("perTx"), 2), totalLimit: parseUnits(text("total"), 2),
        maxPayments: Number(text("count")), validAfter: now - 60, validUntil: now + Math.round(Number(text("days")) * 86_400), gasBudget: parseEther(text("gas")),
        merchants: rows.map((r) => ({ account: address(`merchant${r}`, "Merchant"), category: category(text(`category${r}`)) })),
      };
      const id = newMandateId(terms);
      const hash = await sendRootOp(session, grantCallData(session.d, id, terms), 800_000n + 80_000n * BigInt(rows.length));
      return `Mandate ${id} offered to the wakil in transaction ${hash}. Terms hash to accept: ${termsHash(terms)}`;
    });
  };

  return (
    <Section title="Offer a mandate" intro="The session key can pay only after the wakil accepts these terms. They are fixed once offered. To change them, revoke the mandate and grant a new one. Your wallet asks twice: to sign the operation, then to submit it.">
      <form onSubmit={submit} className="max-w-3xl space-y-6 rounded border border-stone-200 bg-white p-5">
        <Field label="Wakil, the provider that must accept (address)" name="wakil" />
        <Field label="Session key of the wakil's AI agent (address)" name="sessionKey" />
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Allowed merchants</legend>
          {rows.map((r) => (
            <div key={r} className="mb-2 grid grid-cols-[1fr_2fr_auto] items-end gap-3">
              <Field label="Category" name={`category${r}`} value="groceries" />
              <Field label="Merchant address" name={`merchant${r}`} />
              <button type="button" className="secondary mb-0.5" disabled={rows.length === 1} onClick={() => setRows(rows.filter((x) => x !== r))}>Remove</button>
            </div>
          ))}
          <button type="button" className="secondary" onClick={() => setRows([...rows, Math.max(...rows) + 1])}>Add merchant</button>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Limit per payment (mIDR)" name="perTx" type="number" value="100000" />
          <Field label="Total limit incl. ujrah (mIDR)" name="total" type="number" value="250000" />
          <Field label="Maximum payments" name="count" type="number" value="5" />
          <Field label="Valid for (days)" name="days" type="number" value="7" />
          <Field label="Gas budget (ETH)" name="gas" type="number" value="0.01" />
          <Field label="Ujrah per payment (mIDR)" name="fee" type="number" value="1000" />
        </div>
        <Field label="Ujrah recipient (address)" name="feeRecipient" />
        <button className="primary" disabled={busy}>{busy ? "Waiting for wallet and network…" : "Offer mandate"}</button>
      </form>
      {note}
    </Section>
  );
}

const tone = (status: MandateView["status"]) => (status === "Active" ? "good" : status === "Revoked" ? "bad" : status === "Expired" ? "idle" : "warn");

export function MandateList({ session }: { session: Session }) {
  const { data, error, reload } = useLoad(() => mandates(session), [session]);
  const { busy, run, note } = useAction();
  const revoke = (m: MandateView) => void run(async () => {
    const hash = await sendRootOp(session, revokeCallData(session.d, m.id), 200_000n);
    reload();
    return `Mandate ${m.id} revoked in transaction ${hash}`;
  });
  return (
    <Section title="Mandates" intro="Read from the policy contract. Revocation takes effect when its transaction is included." action={<button className="secondary" onClick={reload}>Refresh</button>}>
      {error ? <Note error>{error}</Note> : !data ? <p className="text-sm">Loading…</p> : !data.length ? <p className="text-sm">No mandates yet.</p> : (
        <Table head={["Mandate", "Status", "Merchants", "Used of total", "Per payment", "Payments", "Ujrah", "Valid until", ""]}>
          {data.map((m) => (
            <tr key={m.id}>
              <td><span className="font-mono text-xs">{m.id}</span><br /><span className="text-xs text-stone-600">key </span><Hash value={m.terms.sessionKey} chainId={session.d.chainId} /></td>
              <td><Tag tone={tone(m.status)}>{m.status}</Tag></td>
              <td>{m.terms.merchants.map((x) => <div key={x.account}>{categoryName(x.category)} <Hash value={x.account} chainId={session.d.chainId} /></div>)}</td>
              <td>{idr(m.state.spent)}<br /><span className="text-stone-600">of {idr(m.state.totalLimit)}</span></td>
              <td>{idr(m.state.perTxLimit)}</td>
              <td>{m.state.paymentCount} of {m.state.maxPayments}</td>
              <td>{idr(m.state.feePerPayment)}<br /><Hash value={m.state.feeRecipient} chainId={session.d.chainId} /></td>
              <td className="whitespace-nowrap">{date(m.state.validUntil)}</td>
              <td>{m.status !== "Revoked" && <button className="secondary" disabled={busy} onClick={() => revoke(m)}>Revoke</button>}</td>
            </tr>
          ))}
        </Table>
      )}
      {note}
    </Section>
  );
}

const EVENT = { MandateGranted: "Granted", MandateOffered: "Offered", MandateAccepted: "Accepted by wakil", MandateRevoked: "Revoked", MandatePayment: "Payment" } as const;

export function Audit({ session }: { session: Session }) {
  const { data, error, reload } = useLoad(() => auditLog(session), [session]);
  const chainId = session.d.chainId;
  return (
    <Section title="Audit log" intro="On-chain events of this account. Refused attempts leave no event, and a payment the user did not ask for looks the same as one they did." action={<button className="secondary" onClick={reload}>Refresh</button>}>
      {error ? <Note error>{error}</Note> : !data ? <p className="text-sm">Loading…</p> : !data.length ? <p className="text-sm">No events yet.</p> : (
        <Table head={["Time", "Event", "Mandate", "Session key", "Details", "Authorised by", "Transaction"]}>
          {data.map(({ log, mandateId, sessionKey, time, origin }) => (
            <tr key={`${log.transactionHash}-${log.logIndex}`}>
              <td className="whitespace-nowrap">{date(time)}</td>
              <td>{EVENT[log.eventName]}</td>
              <td className="font-mono text-xs">{mandateId}</td>
              <td>{sessionKey ? <Hash value={sessionKey} chainId={chainId} /> : "-"}</td>
              <td>{log.eventName === "MandatePayment" && <>{idr(log.args.amount)} to {categoryName(log.args.category)} <Hash value={log.args.merchant} chainId={chainId} /><br /><span className="text-stone-600">ujrah {idr(log.args.fee)} to <Hash value={log.args.feeRecipient} chainId={chainId} /></span></>}</td>
              <td>{origin ? <Tag tone={origin === "session key" ? "good" : "bad"}>{origin}</Tag> : log.eventName === "MandateAccepted" ? "wakil" : "account owner"}</td>
              <td><Hash value={log.transactionHash} chainId={chainId} kind="tx" /></td>
            </tr>
          ))}
        </Table>
      )}
    </Section>
  );
}
