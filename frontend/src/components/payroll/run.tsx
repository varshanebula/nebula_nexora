"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, CircleAlert, Info, Loader2, RefreshCw, Send, Trash2, TriangleAlert, Undo2, Wallet } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ConfirmDialog, ReasonDialog } from "@/components/shared/dialogs";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { RequirePermission } from "@/components/shared/require-permission";
import { ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { FLAG, RUN_STATUS, money, monthName, usePayrollAction, type Run, type RunStatus } from "@/lib/payroll";
import { cn } from "@/lib/utils";
import { RunOutputs } from "./outputs";

export function RunStatusPill({ status }: { status: RunStatus }) {
  const meta = RUN_STATUS[status];
  return <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap", meta.className)}>{meta.label}</span>;
}

/** One month's payroll: figures, things to review, and the step that comes next. */
export function PayrollRun() {
  return <RequirePermission permission="payroll:view"><RunBody /></RequirePermission>;
}

function RunBody() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data: run, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "run", id], queryFn: () => api<Run>(`/payroll/runs/${id}`) });
  const [prompt, setPrompt] = useState<"reject" | "discard" | "approve" | "paid" | null>(null);
  const [reference, setReference] = useState("");
  const [referenceError, setReferenceError] = useState<string>();
  const post = (path: string, body?: unknown) => api<Run>(`/payroll/runs/${id}/${path}`, { method: "POST", body: body ?? {} });
  const recalc = usePayrollAction(() => post("recalculate"), "Recalculated from current salaries, attendance and leave.");
  const submit = usePayrollAction(() => post("submit"), "Submitted. An approver has been notified.");
  const withdraw = usePayrollAction(() => post("withdraw"), "Withdrawn. It is a draft again.");
  const decide = usePayrollAction((v: { decision: "APPROVE" | "REJECT"; note?: string }) => post("decide", v), (r) => (r.status === "APPROVED" ? "Approved. Payslips are now visible to employees." : "Sent back to be corrected."));
  const paid = usePayrollAction(() => post("paid", { reference }), "Recorded as paid.");
  const discard = usePayrollAction(() => api(`/payroll/runs/${id}`, { method: "DELETE" }), "Draft discarded.");
  const busy = recalc.isPending || submit.isPending || withdraw.isPending || decide.isPending || paid.isPending;
  const back = <Link href="/payroll" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" aria-hidden />Payroll</Link>;

  if (isPending) return <>{back}<Skeleton className="h-80 rounded-2xl" /></>;
  if (error) return <>{back}<div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;

  const flagged = run.payslips.filter((p) => p.flags.length);
  const serious = run.payslips.filter((p) => p.flags.some((f) => FLAG[f]?.serious)).length;
  const next: Record<RunStatus, string> = {
    DRAFT: "Check the figures and the items to review, then submit for approval. Nothing is visible to employees yet.",
    SUBMITTED: run.can.preparedByYou ? "Waiting for someone else to approve. You prepared this run, so you cannot approve it." : "Review the figures. Approving releases the payslips to employees and applies loan repayments.",
    APPROVED: "Download the bank file below and make the transfer at your bank, then record it here with its reference.",
    PAID: `Recorded as paid${run.paidAt ? ` on ${formatDate(run.paidAt)}` : ""}${run.paidBy ? ` by ${run.paidBy}` : ""}. Reference ${run.paymentReference}.`,
  };

  return (
    <>
      {back}
      <PageHeader
        title={`Payroll for ${monthName(run.month)}`}
        description={<>Prepared by {run.preparedBy ?? "nobody yet"}{run.approvedBy ? ` · approved by ${run.approvedBy}` : ""}</>}
        actions={
          <>
            <RunStatusPill status={run.status} />
            {run.can.discard ? <Button variant="ghost" disabled={busy} onClick={() => setPrompt("discard")}><Trash2 aria-hidden />Discard</Button> : null}
            {run.can.recalculate ? <Button variant="outline" disabled={busy} onClick={() => recalc.mutate()}>{recalc.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}Recalculate</Button> : null}
            {run.can.submit ? <Button disabled={busy || run.headcount === 0} onClick={() => submit.mutate()}>{submit.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}Submit for approval</Button> : null}
            {run.can.withdraw ? <Button variant="outline" disabled={busy} onClick={() => withdraw.mutate()}>{withdraw.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Undo2 aria-hidden />}Withdraw</Button> : null}
            {run.can.decide ? (
              <>
                <Button variant="outline" disabled={busy} onClick={() => setPrompt("reject")}><Undo2 aria-hidden />Send back</Button>
                <Button disabled={busy} onClick={() => setPrompt("approve")}><Check aria-hidden />Approve</Button>
              </>
            ) : null}
            {run.can.markPaid ? <Button disabled={busy} onClick={() => { setReference(""); setReferenceError(undefined); setPrompt("paid"); }}><Wallet aria-hidden />Record payment</Button> : null}
          </>
        }
      />

      <div className="mb-5 flex items-start gap-2.5 rounded-xl bg-muted/60 px-4 py-3 text-sm">
        <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <p>{next[run.status]}</p>
      </div>
      {run.decisionNote && run.status === "DRAFT" ? (
        <div role="status" className="mb-5 flex items-start gap-2.5 rounded-xl bg-status-blocked/10 px-4 py-3 text-sm">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-status-blocked" aria-hidden />
          <p><span className="font-medium">Sent back: </span>{run.decisionNote}</p>
        </div>
      ) : null}

      <ul className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[["People paid", String(run.headcount), run.skipped.length ? `${run.skipped.length} left out` : "Everyone with a salary"], ["Gross pay", money(run.totals.gross), "Before deductions"], ["Take-home pay", money(run.totals.net), `After ${money(run.totals.deductions)} of deductions`], ["Cost to the company", money(run.totals.employerCost), "Gross plus employer contributions"]].map(([label, value, hint]) => (
          <li key={label} className="panel px-4 py-3.5">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="mt-0.5 text-xl font-semibold tracking-tight tabular-nums">{value}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
          </li>
        ))}
      </ul>

      {run.unconfirmedStates.length ? (
        <div role="note" className="mb-5 rounded-xl border border-status-risk/30 bg-status-risk/8 px-4 py-3 text-sm">
          <p className="font-medium">This run uses state rules nobody has confirmed this financial year:{" "}{run.unconfirmedStates.map((s) => s.name).join(", ")}.</p>
          <p className="mt-0.5 text-muted-foreground">Professional tax and welfare fund figures for {run.unconfirmedStates.length === 1 ? "that state" : "those states"} may be out of date. An administrator can confirm them under Payroll, State rules; recalculate afterwards.</p>
        </div>
      ) : null}

      {run.skipped.length || flagged.length ? (
        <Panel title="To review" description={serious ? `${serious} need fixing before the transfer can be made` : "Worth a look before approving"} className="mb-5">
          <ul className="flex flex-col gap-2.5 text-sm">
            {run.skipped.map((s) => (
              <li key={s.employeeId} className="flex items-start gap-2.5"><TriangleAlert className="mt-0.5 size-4 shrink-0 text-status-blocked" aria-hidden /><span><span className="font-medium">{s.name}</span> is not in this run: {s.reason.toLowerCase()}.</span></li>
            ))}
            {flagged.map((p) => (
              <li key={p.id} className="flex items-start gap-2.5">
                <TriangleAlert className={cn("mt-0.5 size-4 shrink-0", p.flags.some((f) => FLAG[f]?.serious) ? "text-status-blocked" : "text-status-risk")} aria-hidden />
                <span><span className="font-medium">{p.employee.name}</span>: {p.flags.map((f) => FLAG[f]?.label ?? f).join("; ").toLowerCase()}.</span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {run.status === "APPROVED" || run.status === "PAID" ? <RunOutputs runId={run.id} /> : null}

      <Panel title="Payslips" description="Statutory amounts are estimates from the configured rates. Open one to see every line." bodyClassName="px-0 pb-0">
        {run.payslips.length ? (
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
              <thead className="border-y text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 pr-3 pl-5 text-left font-medium">Employee</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Days paid</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Unpaid</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Gross</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Deductions</th>
                  <th scope="col" className="py-2 pr-5 pl-3 text-right font-medium">Take-home</th>
                </tr>
              </thead>
              <tbody>
                {run.payslips.map((p) => (
                  <tr key={p.id} className="border-b last:border-0">
                    <th scope="row" className="py-2.5 pr-3 pl-5 text-left font-normal">
                      <Link href={`/payroll/payslips/${p.id}`} className="font-medium hover:underline">{p.employee.name}</Link>
                      <span className="block text-xs text-muted-foreground">{p.employee.department ?? p.employee.jobTitle}{p.flags.length ? <span className={p.flags.some((f) => FLAG[f]?.serious) ? "text-status-blocked" : "text-status-risk"}> · {p.flags.length} to review</span> : null}</span>
                    </th>
                    <td className="px-3 py-2.5 text-right tabular-nums">{p.payableDays}</td>
                    <td className={cn("px-3 py-2.5 text-right tabular-nums", !p.lopDays && "text-muted-foreground")}>{p.lopDays || "—"}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(p.gross)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(p.deductions)}</td>
                    <td className="py-2.5 pr-5 pl-3 text-right font-semibold tabular-nums">{money(p.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="px-5 pb-5 text-sm text-muted-foreground">Nobody is in this run. Set salaries, then recalculate.</p>
        )}
      </Panel>

      <ConfirmDialog open={prompt === "approve"} onClose={() => setPrompt(null)} title={`Approve payroll for ${monthName(run.month)}?`} description={`${run.headcount} payslips become visible to employees, loan repayments are applied and the figures are locked. Take-home pay totals ${money(run.totals.net)}.${serious ? ` ${serious} still need fixing.` : ""}`} confirmLabel="Approve payroll" pending={decide.isPending} onConfirm={() => decide.mutate({ decision: "APPROVE" }, { onSuccess: () => setPrompt(null) })} />
      <ReasonDialog open={prompt === "reject"} onClose={() => setPrompt(null)} title="Send this run back?" description="It returns to a draft for payroll to correct and submit again." label="What needs changing" confirmLabel="Send back" pending={decide.isPending} onConfirm={(note) => decide.mutate({ decision: "REJECT", note }, { onSuccess: () => setPrompt(null) })} />
      <ConfirmDialog open={prompt === "discard"} onClose={() => setPrompt(null)} title="Discard this draft?" description="The calculated payslips are deleted. Salaries, adjustments and loans are not affected, and you can start the month again." confirmLabel="Discard draft" destructive pending={discard.isPending} onConfirm={() => discard.mutate(undefined, { onSuccess: () => router.push("/payroll") })} />
      <Dialog open={prompt === "paid"} onOpenChange={(o) => !o && !paid.isPending && setPrompt(null)}>
        <DialogContent className="glass sm:max-w-md">
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); paid.mutate(undefined, { onSuccess: () => setPrompt(null), onError: (err) => setReferenceError(err instanceof ApiError ? err.fields?.reference : undefined) }); }}>
            <DialogHeader>
              <DialogTitle>Record payment</DialogTitle>
              <DialogDescription>NEXORA does not move money. Do this only after the bank transfer of {money(run.totals.net)} has gone through.</DialogDescription>
            </DialogHeader>
            <Field label="Bank or batch reference" required error={referenceError}><Input className="h-10" maxLength={80} autoFocus value={reference} onChange={(e) => { setReference(e.target.value); setReferenceError(undefined); }} /></Field>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={paid.isPending} onClick={() => setPrompt(null)}>Cancel</Button>
              <Button type="submit" disabled={paid.isPending}>{paid.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Record as paid</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
