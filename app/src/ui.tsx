import { useCallback, useEffect, useState, type ReactNode } from "react";
import { BaseError, formatUnits } from "viem";

export const idr = (n: bigint) => `${Number(formatUnits(n, 2)).toLocaleString("en-US")} mIDR`;
export const date = (seconds: number) => new Date(seconds * 1000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
export const message = (e: unknown) => (e instanceof BaseError ? e.shortMessage : e instanceof Error ? e.message : String(e));

export function Hash({ value, chainId, kind = "address" }: { value: string; chainId?: number; kind?: "address" | "tx" }) {
  const text = <span className="font-mono text-xs" title={value}>{value.slice(0, 8)}…{value.slice(-4)}</span>;
  if (chainId !== 84532) return text;
  return <a className="underline" href={`https://sepolia.basescan.org/${kind}/${value}`} target="_blank" rel="noreferrer">{text}</a>;
}

export function Section({ title, intro, action, children }: { title: string; intro?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">{title}</h2>
          {intro && <p className="mt-1 max-w-prose text-sm text-stone-600">{intro}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export const Table = ({ head, children }: { head: string[]; children: ReactNode }) => (
  <div className="overflow-x-auto rounded border border-stone-200 bg-white">
    <table className="w-full border-collapse">
      <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>
);

const TONES = { good: "bg-emerald-100 text-emerald-900", bad: "bg-red-100 text-red-900", warn: "bg-amber-100 text-amber-900", idle: "bg-stone-200 text-stone-700" };
export const Tag = ({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) => (
  <span className={`inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium ${TONES[tone]}`}>{children}</span>
);

export const Note = ({ error, children }: { error?: boolean; children: ReactNode }) => (
  <p role={error ? "alert" : "status"} className={`mt-4 break-words rounded border px-3 py-2 text-sm ${error ? "border-red-300 bg-red-50 text-red-900" : "border-emerald-300 bg-emerald-50 text-emerald-900"}`}>{children}</p>
);

export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let current = true;
    setError(undefined);
    load().then((x) => current && setData(x), (e: unknown) => current && setError(message(e)));
    return () => { current = false; };
    // The caller lists what `load` depends on.
  }, [...deps, version]);
  return { data, error, reload: useCallback(() => setVersion((v) => v + 1), []) };
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ error: boolean; text: string }>();
  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setResult(undefined);
    try { setResult({ error: false, text: await action() }); } catch (e) { setResult({ error: true, text: message(e) }); }
    setBusy(false);
  };
  return { busy, run, note: result && <Note error={result.error}>{result.text}</Note> };
}
