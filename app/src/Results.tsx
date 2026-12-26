// Shows the files in results/ as they are. No result is written in this source file.
import { Section, Table, Tag, Hash } from "./ui.tsx";

type E2E = {
  chainId: number; network: string; generatedAt: string; bundler: string | null;
  scenarios: { id: string; requirement: string; scenario: string; expected: string; observed: string; asExpected: boolean; reason?: string; txHash?: string; note?: string }[];
  gas: { operation: string; actualGasUsed?: string; transactionGasUsed: string; txHash: string; via: string }[];
};
type Forge = { source: string; passed: number; failed: number; skipped: number; tests: { name: string; suite: string; status: string; results: { id: string; outcome: string; phase: string; reason: string }[] }[] };

const e2e = Object.values(import.meta.glob<E2E>("../../results/e2e-*.json", { eager: true, import: "default" }));
const forge = Object.values(import.meta.glob<Forge>("../../results/forge-test-*.json", { eager: true, import: "default" }));

export function Results() {
  if (!e2e.length && !forge.length) return <p className="text-sm">No result files in results/ yet.</p>;
  return (
    <div className="space-y-10">
      {e2e.map((run) => (
        <Section key={run.chainId} title={`Scenarios on ${run.network}`} intro={`Run at ${new Date(run.generatedAt).toLocaleString("en-GB")} with bundler ${run.bundler ?? "none"}. A scenario marked as a limit is accepted because the contract cannot prevent it.`}>
          <Table head={["ID", "Requirement", "Scenario", "Observed", "As expected", "Reason", "Transaction"]}>
            {run.scenarios.map((s) => (
              <tr key={s.id}>
                <td className="font-medium">{s.id}</td><td>{s.requirement}</td>
                <td>{s.scenario}{s.note && <div className="text-xs text-stone-600">{s.note}</div>}</td>
                <td><Tag tone={s.note?.startsWith("Limit") ? "warn" : "idle"}>{s.observed}</Tag></td>
                <td><Tag tone={s.asExpected ? "good" : "bad"}>{s.asExpected ? "yes" : "no"}</Tag></td>
                <td className="max-w-xs break-all font-mono text-xs">{s.reason}</td>
                <td>{s.txHash && <Hash value={s.txHash} chainId={run.chainId} kind="tx" />}</td>
              </tr>
            ))}
          </Table>
          <div className="mt-4 max-w-2xl"><Table head={["Operation", "UserOp gas", "Transaction gas", "Transaction"]}>
            {run.gas.map((g) => <tr key={g.operation}><td>{g.operation}</td><td>{g.actualGasUsed ? Number(g.actualGasUsed).toLocaleString("en-US") : "-"}</td><td>{Number(g.transactionGasUsed).toLocaleString("en-US")}</td><td><Hash value={g.txHash} chainId={run.chainId} kind="tx" /></td></tr>)}
          </Table></div>
        </Section>
      ))}
      {forge.map((f) => (
        <Section key={f.source} title="Contract tests" intro={`${f.passed} passed, ${f.failed} failed, ${f.skipped} skipped. Source: ${f.source}`}>
          <Table head={["Suite", "Test", "Status", "Observed"]}>
            {f.tests.map((t) => (
              <tr key={`${t.suite}.${t.name}`}>
                <td>{t.suite}</td><td className="font-mono text-xs">{t.name}</td><td><Tag tone={t.status === "PASS" ? "good" : "bad"}>{t.status}</Tag></td>
                <td className="max-w-md break-all font-mono text-xs">{t.results.map((r) => <div key={r.id}>{r.id} {r.outcome} {r.reason}</div>)}</td>
              </tr>
            ))}
          </Table>
        </Section>
      ))}
    </div>
  );
}
