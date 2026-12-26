import { useState } from "react";
import { formatEther } from "viem";
import { balances, connect, createAccount, fundAccount, type Session } from "./lib/chain.ts";
import { Audit, Grant, MandateList } from "./Mandates.tsx";
import { Results } from "./Results.tsx";
import { Hash, Note, idr, message, useAction, useLoad } from "./ui.tsx";

const TABS = ["Grant", "Mandates", "Audit log", "Test results"] as const;

export function App() {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Mandates");
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState<string>();
  const open = () => connect().then((s) => { setSession(s); setError(undefined); }, (e: unknown) => setError(message(e)));

  return (
    <div className="mx-auto max-w-7xl px-6 py-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Wakalah-by-Design</h1>
          <p className="text-sm text-stone-600">Research prototype, unaudited, testnet only. mIDR is a test token, not a means of payment.</p>
        </div>
        {session ? <Account key={session.account + session.deployed} session={session} onChange={open} /> : <button className="primary" onClick={open}>Connect wallet</button>}
      </header>
      {error && <Note error>{error}</Note>}
      <nav className="my-6 flex gap-6 border-b border-stone-300">
        {TABS.map((t) => (
          <button key={t} aria-current={tab === t ? "page" : undefined} onClick={() => setTab(t)}
            className={`-mb-px border-b-2 pb-2 text-sm ${tab === t ? "border-emerald-800 font-medium" : "border-transparent text-stone-600 hover:text-stone-900"}`}>{t}</button>
        ))}
      </nav>
      <main>
        {tab === "Test results" ? <Results />
          : !session ? <p className="text-sm">Connect the muwakkil's wallet to continue.</p>
          : !session.deployed ? <p className="text-sm">Create the smart account first.</p>
          : tab === "Grant" ? <Grant session={session} />
          : tab === "Mandates" ? <MandateList session={session} />
          : <Audit session={session} />}
      </main>
    </div>
  );
}

function Account({ session, onChange }: { session: Session; onChange: () => Promise<void> }) {
  const { data, reload } = useLoad(() => balances(session), [session]);
  const { busy, run, note } = useAction();
  return (
    <div className="text-sm">
      <div>Smart account <Hash value={session.account} chainId={session.d.chainId} />{data && <> · {idr(data.idr)} · {Number(formatEther(data.eth)).toFixed(4)} test ETH</>}</div>
      <div className="mt-2 flex justify-end gap-2">
        {!session.deployed && <button className="primary" disabled={busy} onClick={() => run(async () => { await createAccount(session); await onChange(); return "Account created"; })}>Create smart account</button>}
        {session.deployed && <button className="secondary" disabled={busy} onClick={() => run(async () => { await fundAccount(session); reload(); return "Funded"; })}>Add test funds</button>}
      </div>
      {note}
    </div>
  );
}
