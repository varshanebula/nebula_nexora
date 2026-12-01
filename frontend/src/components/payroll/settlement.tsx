"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, CircleAlert, Info, Loader2, Plus, Printer, RefreshCw, Send, Trash2, TriangleAlert, Undo2, UserMinus, Wallet, X } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ConfirmDialog, ReasonDialog } from "@/components/shared/dialogs";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { RequirePermission } from "@/components/shared/require-permission";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { RUN_STATUS, money, moneyExact, monthName, usePayrollAction, type Line, type RunStatus } from "@/lib/payroll";
import type { Person } from "@/lib/time";
import { cn } from "@/lib/utils";
import { ESTIMATE_NOTE, Lines } from "./my-pay";

interface Item { label: string; amount: number }
interface Inputs { noticeShortfallDays: number; otherEarnings: Item[]; otherDeductions: Item[]; note: string | null }
export interface Settlement {
  id: string;
  status: RunStatus;
  flags?: string[];
  stale?: boolean;
  lastWorkingDay: string;
  salaryMonth: string | null;
  organization: string;
  employee: { id: string; name: string; code: string; jobTitle: string; department: string | null; location: string; joiningDate: string };
  inputs: Inputs;
  salary: { month: string; payableDays: number; lopDays: number; calendarDays: number } | null;
  encashed: { leaveTypeId: string; name: string; days: number }[];
  gratuityYears: number | null;
  earnings: Line[];
  deductions: Line[];
  gross: number;
  totalDeductions: number;
  net: number;
  assetsHeld: string[];
  preparedBy?: string | null;
  approvedBy: string | null;
  decisionNote: string | null;
  paidBy: string | null;
  paidAt: string | null;
  paymentReference: string | null;
  can?: { edit: boolean; submit: boolean; discard: boolean; withdraw: boolean; decide: boolean; preparedByYou: boolean; markPaid: boolean };
}

const SETTLEMENT_STATUS: Record<RunStatus, string> = { DRAFT: "Draft", SUBMITTED: "Waiting for approval", APPROVED: "Approved, not yet paid", PAID: "Paid" };
const Pill = ({ status }: { status: RunStatus }) => <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap", RUN_STATUS[status].className)}>{SETTLEMENT_STATUS[status]}</span>;

/** What each review flag means for this settlement, in words. */
function flagText(flag: string, s: Settlement): { text: string; serious: boolean } | null {
  switch (flag) {
    case "BEFORE_LAST_DAY": return { text: `Calculated before the last working day (${formatDate(s.lastWorkingDay)}). It assumes they work until then; recalculate after it.`, serious: false };
    case "ASSETS_NOT_RETURNED": return { text: `Still recorded as holding: ${s.assetsHeld.join(", ")}. Add a deduction for anything that will not be returned.`, serious: true };
    case "NO_BANK_DETAILS": return { text: "No verified bank details, so the transfer cannot be made yet.", serious: true };
    case "EMPLOYEE_OWES": return { text: "Deductions exceed what is owed: the employee owes the company the difference.", serious: true };
    case "NO_SALARY_MONTH": return { text: "The final month's salary was already paid by a payroll run, so it is not included here.", serious: false };
    default: return null;
  }
}

/** The statement itself: who, what is owed, what is deducted, and the result. Prints on one page. */
export function Statement({ s }: { s: Settlement }) {
  return (
    <article className={cn("panel p-6 sm:p-8", "print:border-0 print:bg-white print:p-0 print:text-black print:shadow-none")}>
      <header className="flex flex-wrap items-start justify-between gap-4 border-b pb-5">
        <div>
          <p className="text-lg font-semibold">{s.organization}</p>
          <p className="text-sm text-muted-foreground">Full-and-final settlement</p>
        </div>
        <p className="text-sm text-muted-foreground">{s.status === "PAID" && s.paidAt ? `Paid on ${formatDate(s.paidAt)}` : s.status === "APPROVED" ? "Approved, payment pending" : "Not yet approved"}</p>
      </header>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-b py-5 text-sm sm:grid-cols-4">
        {[["Employee", s.employee.name], ["Employee ID", s.employee.code], ["Job title", s.employee.jobTitle], ["Department", s.employee.department ?? "—"], ["Joined", formatDate(s.employee.joiningDate)], ["Last working day", formatDate(s.lastWorkingDay)], ["Final month", s.salary ? `${s.salary.payableDays} of ${s.salary.calendarDays} days, ${monthName(s.salary.month)}` : "Paid in payroll"], ["Leave paid out", s.encashed.length ? `${s.encashed.reduce((n, e) => n + e.days, 0)} days` : "None"]].map(([label, value]) => (
          <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-0.5">{value}</dd></div>
        ))}
      </dl>
      <div className="grid grid-cols-1 gap-8 py-5 sm:grid-cols-2">
        <Lines title="Owed to the employee" lines={s.earnings} total={s.gross} totalLabel="Total owed" />
        <Lines title="Deducted" lines={s.deductions} total={s.totalDeductions} totalLabel="Total deducted" />
      </div>
      <div className={cn("flex items-baseline justify-between gap-4 rounded-xl px-5 py-4 print:border print:bg-white", s.net < 0 ? "bg-status-blocked/10" : "bg-muted/60")}>
        <p className="text-sm font-semibold">{s.net < 0 ? "Owed by the employee" : "Amount payable"}</p>
        <p className="text-2xl font-semibold tracking-tight tabular-nums">{moneyExact(Math.abs(s.net))}</p>
      </div>
      <p className="mt-4 text-xs text-muted-foreground">{ESTIMATE_NOTE} Leave encashment and gratuity follow your organisation&apos;s configured rules; the tax treatment of those payments is not calculated here.</p>
    </article>
  );
}

// ── Payroll's list ──

interface ListRow { employee: Person; lastWorkingDay: string; hasLeft: boolean; settlement: { id: string; status: RunStatus; flags: string[] } | null; isSelf: boolean }

export function Settlements() {
  const router = useRouter();
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "settlements"], queryFn: () => api<{ canPrepare: boolean; items: ListRow[] }>("/payroll/settlements") });
  const start = usePayrollAction((employeeId: string) => api<Settlement>("/payroll/settlements", { method: "POST", body: { employeeId } }), "Calculated. Review it before submitting.");
  if (isPending) return <Skeleton className="h-48 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  if (!data.items.length) return <div className="panel"><EmptyState icon={UserMinus} title="Nobody is leaving" description="When an offboarding sets someone's last working day, they appear here for their final settlement." /></div>;
  return (
    <div className="panel relative overflow-x-auto">
      <table className="w-full min-w-[38rem] text-sm">
        <thead className="border-b text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="py-2.5 pr-3 pl-5 text-left font-medium">Employee</th>
            <th scope="col" className="px-3 py-2.5 text-left font-medium">Last working day</th>
            <th scope="col" className="px-3 py-2.5 text-left font-medium">Settlement</th>
            <th scope="col" className="py-2.5 pr-5 pl-3"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {data.items.map((r) => (
            <tr key={r.employee.id} className="border-b last:border-0">
              <th scope="row" className="py-3 pr-3 pl-5 text-left font-normal">
                <span className="block font-medium">{r.employee.name}</span>
                <span className="block text-xs text-muted-foreground">{r.employee.jobTitle}{r.employee.department ? ` · ${r.employee.department}` : ""}</span>
              </th>
              <td className="px-3 py-3">{formatDate(r.lastWorkingDay)}{r.hasLeft ? <span className="text-xs text-muted-foreground"> · has left</span> : null}</td>
              <td className="px-3 py-3">{r.settlement ? <Pill status={r.settlement.status} /> : <span className="text-muted-foreground">Not started</span>}</td>
              <td className="py-2 pr-5 pl-3 text-right">
                {r.settlement ? (
                  <Button size="sm" variant="ghost" nativeButton={false} render={<Link href={`/payroll/settlements/${r.settlement.id}`} />}>Open</Button>
                ) : data.canPrepare && !r.isSelf ? (
                  <Button size="sm" variant="outline" disabled={start.isPending} onClick={() => start.mutate(r.employee.id, { onSuccess: (s) => router.push(`/payroll/settlements/${s.id}`) })}>
                    {start.isPending && start.variables === r.employee.id ? <Loader2 className="animate-spin" aria-hidden /> : null}
                    Start settlement
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── One settlement, for payroll and the approver ──

export function SettlementPage() {
  return <RequirePermission permission="payroll:view"><Body /></RequirePermission>;
}

function ItemsEditor({ title, hint, items, onChange, errors }: { title: string; hint: string; items: { label: string; amount: string }[]; onChange: (items: { label: string; amount: string }[]) => void; errors: Record<string, string> }) {
  const problem = Object.entries(errors).find(([k]) => k.startsWith(title === "Other amounts owed" ? "otherEarnings" : "otherDeductions"))?.[1];
  return (
    <fieldset>
      <legend className="text-sm font-medium">{title}</legend>
      <p className="mb-2 text-xs text-muted-foreground">{hint}</p>
      <ul className="flex flex-col gap-2">
        {items.map((it, i) => (
          <li key={i} className="grid grid-cols-[1fr_8rem_auto] gap-2">
            <Input aria-label={`${title} ${i + 1}: what it is`} className="h-10" maxLength={60} placeholder="What it is" value={it.label} onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
            <Input aria-label={`${title} ${i + 1}: amount in rupees`} className="h-10" type="number" min={0} inputMode="decimal" placeholder="₹" value={it.amount} onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
            <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${it.label || "this line"}`} onClick={() => onChange(items.filter((_, j) => j !== i))}><X aria-hidden /></Button>
          </li>
        ))}
      </ul>
      {problem ? <p role="alert" className="mt-1.5 text-xs text-destructive">{problem}</p> : null}
      <Button type="button" size="sm" variant="ghost" className="mt-1.5" disabled={items.length >= 10} onClick={() => onChange([...items, { label: "", amount: "" }])}><Plus aria-hidden />Add a line</Button>
    </fieldset>
  );
}

function InputsForm({ s }: { s: Settlement }) {
  const text = (items: Item[]) => items.map((i) => ({ label: i.label, amount: String(i.amount) }));
  const [notice, setNotice] = useState(String(s.inputs.noticeShortfallDays || ""));
  const [earnings, setEarnings] = useState(text(s.inputs.otherEarnings));
  const [deductions, setDeductions] = useState(text(s.inputs.otherDeductions));
  const [note, setNote] = useState(s.inputs.note ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const numbers = (items: { label: string; amount: string }[]) => items.filter((i) => i.label.trim() || i.amount).map((i) => ({ label: i.label, amount: Number(i.amount) }));
  const save = usePayrollAction(() => api<Settlement>(`/payroll/settlements/${s.id}`, { method: "PUT", body: { noticeShortfallDays: Number(notice || 0), otherEarnings: numbers(earnings), otherDeductions: numbers(deductions), note } }), "Saved and recalculated.");
  const clear = () => setErrors({});
  return (
    <Panel title="Adjust this settlement" description="Everything else is worked out from the records. Saving recalculates the figures.">
      <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onError: (err) => setErrors(err instanceof ApiError ? (err.fields ?? {}) : {}) }); }}>
        <Field label="Days of notice not served" hint="Recovered at one day's gross pay each. Leave empty if the notice was served or waived." error={errors.noticeShortfallDays} className="sm:max-w-xs">
          <Input className="h-10" type="number" min={0} max={180} step={0.5} value={notice} onChange={(e) => { setNotice(e.target.value); clear(); }} />
        </Field>
        <ItemsEditor title="Other amounts owed" hint="For example a bonus that is due, or an expense to reimburse." items={earnings} onChange={(v) => { setEarnings(v); clear(); }} errors={errors} />
        <ItemsEditor title="Other deductions" hint="For example the value of an asset that will not be returned." items={deductions} onChange={(v) => { setDeductions(v); clear(); }} errors={errors} />
        <Field label="Note" hint="Why these adjustments were made. Seen by the approver." error={errors.note}><Input className="h-10" maxLength={300} value={note} onChange={(e) => { setNote(e.target.value); clear(); }} /></Field>
        {save.error && !Object.keys(errors).length ? <p role="alert" className="text-sm text-destructive">{errorMessage(save.error)}</p> : null}
        <div><Button type="submit" variant="outline" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}Save and recalculate</Button></div>
      </form>
    </Panel>
  );
}

function Body() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data: s, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "settlement", id], queryFn: () => api<Settlement>(`/payroll/settlements/${id}`) });
  const [prompt, setPrompt] = useState<"approve" | "reject" | "discard" | "paid" | null>(null);
  const [reference, setReference] = useState("");
  const [referenceError, setReferenceError] = useState<string>();
  const post = (path: string, body?: unknown) => api<Settlement>(`/payroll/settlements/${id}/${path}`, { method: "POST", body: body ?? {} });
  const recalc = usePayrollAction(() => post("recalculate"), "Recalculated from current records.");
  const submit = usePayrollAction(() => post("submit"), "Submitted. An approver has been notified.");
  const withdraw = usePayrollAction(() => post("withdraw"), "Withdrawn. It is a draft again.");
  const decide = usePayrollAction((v: { decision: "APPROVE" | "REJECT"; note?: string }) => post("decide", v), (r) => (r.status === "APPROVED" ? "Approved. The employee can now see it." : "Sent back to be corrected."));
  const paid = usePayrollAction(() => post("paid", { reference }), "Recorded as paid.");
  const discard = usePayrollAction(() => api(`/payroll/settlements/${id}`, { method: "DELETE" }), "Draft discarded.");
  const busy = recalc.isPending || submit.isPending || withdraw.isPending || decide.isPending || paid.isPending;
  const back = <Link href="/payroll" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground print:hidden"><ArrowLeft className="size-4" aria-hidden />Payroll</Link>;

  if (isPending) return <>{back}<Skeleton className="h-80 rounded-2xl" /></>;
  if (error) return <>{back}<div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;
  const can = s.can!;
  const flags = (s.flags ?? []).map((f) => flagText(f, s)).filter((f): f is { text: string; serious: boolean } => !!f);
  const next: Record<RunStatus, string> = {
    DRAFT: "Check the figures, add any adjustments, then submit for approval. The employee cannot see this yet.",
    SUBMITTED: can.preparedByYou ? "Waiting for someone else to approve. You prepared this settlement, so you cannot approve it." : "Review the figures. Approving clears their loans, takes the paid-out leave off their balance and lets the employee see it.",
    APPROVED: s.net < 0 ? "The employee owes this amount. Record it here once it has been recovered." : "Make the bank transfer outside NEXORA, then record it here with its reference.",
    PAID: `Recorded as paid${s.paidAt ? ` on ${formatDate(s.paidAt)}` : ""}${s.paidBy ? ` by ${s.paidBy}` : ""}. Reference ${s.paymentReference}.`,
  };

  return (
    <>
      {back}
      <div className="print:hidden">
        <PageHeader
          title={`${s.employee.name}'s final settlement`}
          description={<>Last working day {formatDate(s.lastWorkingDay)} · prepared by {s.preparedBy ?? "nobody yet"}{s.approvedBy ? ` · approved by ${s.approvedBy}` : ""}</>}
          actions={
            <>
              <Pill status={s.status} />
              {can.discard ? <Button variant="ghost" disabled={busy} onClick={() => setPrompt("discard")}><Trash2 aria-hidden />Discard</Button> : null}
              {can.edit ? <Button variant="outline" disabled={busy} onClick={() => recalc.mutate()}>{recalc.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}Recalculate</Button> : null}
              {can.submit ? <Button disabled={busy || s.stale} onClick={() => submit.mutate()}>{submit.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}Submit for approval</Button> : null}
              {can.withdraw ? <Button variant="outline" disabled={busy} onClick={() => withdraw.mutate()}>{withdraw.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Undo2 aria-hidden />}Withdraw</Button> : null}
              {can.decide ? (
                <>
                  <Button variant="outline" disabled={busy} onClick={() => setPrompt("reject")}><Undo2 aria-hidden />Send back</Button>
                  <Button disabled={busy} onClick={() => setPrompt("approve")}><Check aria-hidden />Approve</Button>
                </>
              ) : null}
              {can.markPaid ? <Button disabled={busy} onClick={() => { setReference(""); setReferenceError(undefined); setPrompt("paid"); }}><Wallet aria-hidden />Record payment</Button> : null}
              {s.status === "APPROVED" || s.status === "PAID" ? <Button variant="outline" onClick={() => window.print()}><Printer aria-hidden />Print</Button> : null}
            </>
          }
        />
        <div className="mb-5 flex items-start gap-2.5 rounded-xl bg-muted/60 px-4 py-3 text-sm"><Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /><p>{next[s.status]}</p></div>
        {s.stale && s.status === "DRAFT" ? <div role="alert" className="mb-5 flex items-start gap-2.5 rounded-xl bg-status-blocked/10 px-4 py-3 text-sm"><CircleAlert className="mt-0.5 size-4 shrink-0 text-status-blocked" aria-hidden /><p>The last working day has changed since this was calculated. Recalculate before submitting.</p></div> : null}
        {s.decisionNote && s.status === "DRAFT" ? <div role="status" className="mb-5 flex items-start gap-2.5 rounded-xl bg-status-blocked/10 px-4 py-3 text-sm"><CircleAlert className="mt-0.5 size-4 shrink-0 text-status-blocked" aria-hidden /><p><span className="font-medium">Sent back: </span>{s.decisionNote}</p></div> : null}
        {flags.length && s.status !== "PAID" ? (
          <Panel title="To review" className="mb-5">
            <ul className="flex flex-col gap-2.5 text-sm">
              {flags.map((f) => <li key={f.text} className="flex items-start gap-2.5"><TriangleAlert className={cn("mt-0.5 size-4 shrink-0", f.serious ? "text-status-blocked" : "text-status-risk")} aria-hidden /><span>{f.text}</span></li>)}
            </ul>
          </Panel>
        ) : null}
      </div>

      <div className={cn("grid grid-cols-1 gap-5 *:min-w-0", can.edit && "xl:grid-cols-[1fr_24rem]")}>
        <div>
          <Statement s={s} />
          {s.inputs.note ? <p className="mt-3 text-sm text-muted-foreground print:hidden"><span className="font-medium text-foreground">Note from payroll: </span>{s.inputs.note}</p> : null}
        </div>
        {/* Keyed so the form starts from the saved values after each recalculation. */}
        {can.edit ? <div className="print:hidden"><InputsForm key={`${s.net}:${s.inputs.noticeShortfallDays}:${s.inputs.otherEarnings.length}:${s.inputs.otherDeductions.length}`} s={s} /></div> : null}
      </div>

      <ConfirmDialog open={prompt === "approve"} onClose={() => setPrompt(null)} title={`Approve ${s.employee.name}'s settlement?`} description={`${s.net < 0 ? `They owe ${money(-s.net)}` : `${money(s.net)} becomes payable`}. Their loans are cleared, ${s.encashed.reduce((n, e) => n + e.days, 0)} days of paid-out leave come off their balance, the figures are locked and they can see the statement.`} confirmLabel="Approve settlement" pending={decide.isPending} onConfirm={() => decide.mutate({ decision: "APPROVE" }, { onSuccess: () => setPrompt(null) })} />
      <ReasonDialog open={prompt === "reject"} onClose={() => setPrompt(null)} title="Send this settlement back?" description="It returns to a draft for payroll to correct and submit again." label="What needs changing" confirmLabel="Send back" pending={decide.isPending} onConfirm={(note) => decide.mutate({ decision: "REJECT", note }, { onSuccess: () => setPrompt(null) })} />
      <ConfirmDialog open={prompt === "discard"} onClose={() => setPrompt(null)} title="Discard this draft?" description="Nothing else is affected, and the settlement can be started again." confirmLabel="Discard draft" destructive pending={discard.isPending} onConfirm={() => discard.mutate(undefined, { onSuccess: () => router.push("/payroll") })} />
      <Dialog open={prompt === "paid"} onOpenChange={(o) => !o && !paid.isPending && setPrompt(null)}>
        <DialogContent className="glass sm:max-w-md">
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); paid.mutate(undefined, { onSuccess: () => setPrompt(null), onError: (err) => setReferenceError(err instanceof ApiError ? err.fields?.reference : undefined) }); }}>
            <DialogHeader>
              <DialogTitle>Record payment</DialogTitle>
              <DialogDescription>NEXORA does not move money. Do this only after {s.net < 0 ? `the ${money(-s.net)} has been recovered` : `the transfer of ${money(s.net)} has gone through`}.</DialogDescription>
            </DialogHeader>
            <Field label="Bank or receipt reference" required error={referenceError}><Input className="h-10" maxLength={80} autoFocus value={reference} onChange={(e) => { setReference(e.target.value); setReferenceError(undefined); }} /></Field>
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

// ── The employee's own ──

export function MySettlement() {
  const { data: s, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "settlement", "mine"], queryFn: () => api<Settlement | null>("/payroll/settlements/mine") });
  const back = <Link href="/pay" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground print:hidden"><ArrowLeft className="size-4" aria-hidden />My pay</Link>;
  if (isPending) return <>{back}<Skeleton className="h-96 rounded-2xl" /></>;
  if (error) return <>{back}<div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;
  if (!s) return <>{back}<div className="panel"><EmptyState icon={Wallet} title="No settlement to show" description="If you are leaving, your full-and-final settlement appears here once it has been approved." /></div></>;
  return (
    <>
      {back}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <h1 className="text-2xl font-semibold tracking-tight">Your full-and-final settlement</h1>
        <Button variant="outline" onClick={() => window.print()}><Printer aria-hidden />Print or save as PDF</Button>
      </div>
      <div className="mx-auto max-w-3xl print:max-w-none"><Statement s={s} /></div>
    </>
  );
}
