"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Banknote, Calculator, Loader2, Pencil, Play, Plus, Search, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ConfirmDialog, ReasonDialog } from "@/components/shared/dialogs";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { RequirePermission } from "@/components/shared/require-permission";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { TAB_CLASS } from "@/components/leave/leave";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ApiError, api, errorMessage } from "@/lib/api";
import { useCan } from "@/lib/auth";
import { formatDate } from "@/lib/format";
import { money, monthName, usePayrollAction, type Breakdown, type LoanView, type RunListItem } from "@/lib/payroll";
import { useLinkedTab, type Person } from "@/lib/time";
import { cn } from "@/lib/utils";
import { ESTIMATE_NOTE } from "./my-pay";
import { RunStatusPill } from "./run";
import { Settlements } from "./settlement";
import { Registrations } from "./outputs";
import { States } from "./states";
import { TaxDeclarations } from "./tax";

const fieldsOf = (err: unknown) => (err instanceof ApiError ? (err.fields ?? {}) : {});
const pill = (text: string, tone: "muted" | "ready" | "risk") => <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap", tone === "ready" ? "bg-status-ready/14 text-status-ready" : tone === "risk" ? "bg-status-risk/14 text-status-risk" : "bg-muted text-muted-foreground")}>{text}</span>;

export function Payroll() {
  const linked = useLinkedTab();
  const [picked, setTab] = useState<string | null>(null);
  const tab = picked ?? (linked && ["runs", "salaries", "extras", "leavers", "tax", "rates", "states", "registrations"].includes(linked) ? linked : "runs");
  return (
    <RequirePermission permission="payroll:view">
      <PageHeader title="Payroll" description="Salaries, monthly runs and payslips. Every figure here is confidential, and each view is recorded." />
      <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="gap-5">
        <div className="overflow-x-auto">
          <TabsList variant="line" className="h-10 gap-1 border-b">
            {[["runs", "Monthly runs"], ["salaries", "Salaries"], ["extras", "Adjustments and loans"], ["leavers", "Final settlements"], ["tax", "Tax declarations"], ["rates", "Rates"], ["states", "State rules"], ["registrations", "Registrations"]].map(([value, label]) => <TabsTrigger key={value} value={value!} className={TAB_CLASS}>{label}</TabsTrigger>)}
          </TabsList>
        </div>
        <TabsContent value="runs"><Runs /></TabsContent>
        <TabsContent value="salaries"><Salaries /></TabsContent>
        <TabsContent value="extras"><Extras /></TabsContent>
        <TabsContent value="leavers"><Settlements /></TabsContent>
        <TabsContent value="tax"><TaxDeclarations /></TabsContent>
        <TabsContent value="rates"><Rates /></TabsContent>
        <TabsContent value="states"><States /></TabsContent>
        <TabsContent value="registrations"><Registrations /></TabsContent>
      </Tabs>
    </RequirePermission>
  );
}

// ── Monthly runs ──

function Runs() {
  const router = useRouter();
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "runs"], queryFn: () => api<{ currentMonth: string; canPrepare: boolean; canApprove: boolean; items: RunListItem[] }>("/payroll/runs") });
  const [month, setMonth] = useState("");
  const [monthError, setMonthError] = useState<string>();
  const start = usePayrollAction((m: string) => api<{ id: string }>("/payroll/runs", { method: "POST", body: { month: m } }), "Calculated. Review it before submitting.");
  if (isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const chosen = month || data.currentMonth;
  const exists = data.items.some((r) => r.month === chosen);
  return (
    <div className="flex flex-col gap-5">
      {data.canPrepare ? (
        <form
          className="panel flex flex-col gap-3 p-5 sm:flex-row sm:items-end"
          onSubmit={(e) => { e.preventDefault(); start.mutate(chosen, { onSuccess: (r) => router.push(`/payroll/runs/${r.id}`), onError: (err) => setMonthError(fieldsOf(err).month) }); }}
        >
          <Field label="Month" error={monthError} hint={exists ? "This month already has a run." : "Calculates a draft from salaries, attendance and leave. Nothing is paid or shown to employees."} className="sm:w-64">
            <Input type="month" className="h-10" max={data.currentMonth} value={chosen} onChange={(e) => { setMonth(e.target.value); setMonthError(undefined); }} />
          </Field>
          <Button type="submit" className={cn("h-10", !monthError && "sm:mb-[1.375rem]")} disabled={start.isPending || exists}>
            {start.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Play aria-hidden />}
            Calculate payroll
          </Button>
        </form>
      ) : null}
      {data.items.length ? (
        <div className="panel relative overflow-x-auto">
          <table className="w-full min-w-[42rem] text-sm">
            <thead className="border-b text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="py-2.5 pr-3 pl-5 text-left font-medium">Month</th>
                <th scope="col" className="px-3 py-2.5 text-left font-medium">Status</th>
                <th scope="col" className="px-3 py-2.5 text-right font-medium">People</th>
                <th scope="col" className="px-3 py-2.5 text-right font-medium">Take-home pay</th>
                <th scope="col" className="py-2.5 pr-5 pl-3 text-left font-medium">Prepared / approved</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((r) => (
                <tr key={r.id} className="border-b last:border-0">
                  <th scope="row" className="py-3 pr-3 pl-5 text-left font-medium"><Link href={`/payroll/runs/${r.id}`} className="hover:underline">{monthName(r.month)}</Link></th>
                  <td className="px-3 py-3"><RunStatusPill status={r.status} /></td>
                  <td className="px-3 py-3 text-right tabular-nums">{r.headcount}</td>
                  <td className="px-3 py-3 text-right font-semibold tabular-nums">{money(r.totalNet)}</td>
                  <td className="py-3 pr-5 pl-3 text-muted-foreground">{r.preparedBy ?? "—"}{r.approvedBy ? ` / ${r.approvedBy}` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="panel"><EmptyState icon={Banknote} title="No payroll has been run yet" description="Set salaries first, then calculate the month." /></div>
      )}
    </div>
  );
}

// ── Salaries ──

interface SalaryRow { employee: Person & { status: string; joiningDate: string }; monthlyGross: number | null; annualCtc: number | null; effectiveFrom: string | null; isSelf: boolean }
interface StateUsed { code: string | null; name: string | null; from: "salary" | "location"; hasRules: boolean }
interface SalaryDetail { employee: { id: string; name: string; jobTitle: string; location: string }; state: StateUsed; current: (Breakdown & { effectiveFrom: string; pf: boolean; esi: boolean; pt: boolean; tds: boolean; annualCtc: number | null; state: string | null }) | null; history: { id: string; effectiveFrom: string; monthlyGross: number; reason: string | null; by: string | null }[]; canChange: boolean }

function Salaries() {
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<SalaryRow | null>(null);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "salaries"], queryFn: () => api<{ today: string; canPrepare: boolean; items: SalaryRow[] }>("/payroll/salaries") });
  if (isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const rows = data.items.filter((r) => r.employee.name.toLowerCase().includes(q.trim().toLowerCase()));
  const missing = data.items.filter((r) => r.monthlyGross === null).length;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input aria-label="Search by name" placeholder="Search by name" className="h-10 pl-9" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <p className="text-sm text-muted-foreground">{missing ? <span className="text-status-risk">{missing} {missing === 1 ? "person has" : "people have"} no salary and will be left out of payroll.</span> : "Everyone has a salary."}</p>
      </div>
      <div className="panel relative overflow-x-auto">
        <table className="w-full min-w-[46rem] text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="py-2.5 pr-3 pl-5 text-left font-medium">Employee</th>
              <th scope="col" className="px-3 py-2.5 text-right font-medium">Gross a month</th>
              <th scope="col" className="px-3 py-2.5 text-right font-medium">CTC a year</th>
              <th scope="col" className="px-3 py-2.5 text-left font-medium">Since</th>
              <th scope="col" className="py-2.5 pr-5 pl-3"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.employee.id} className="border-b last:border-0">
                <th scope="row" className="py-2.5 pr-3 pl-5 text-left font-normal">
                  <span className="block font-medium">{r.employee.name}</span>
                  <span className="block text-xs text-muted-foreground">{r.employee.jobTitle}{r.employee.status === "PRE_JOINING" ? ` · joins ${formatDate(r.employee.joiningDate)}` : ""}</span>
                </th>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{r.monthlyGross === null ? <span className="font-normal text-status-risk">Not set</span> : money(r.monthlyGross)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{r.annualCtc ? money(r.annualCtc) : "—"}</td>
                <td className="px-3 py-2.5 text-muted-foreground">{r.effectiveFrom ? formatDate(r.effectiveFrom) : "—"}</td>
                <td className="py-1.5 pr-5 pl-3 text-right">
                  <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>{data.canPrepare && !r.isSelf ? <><Pencil aria-hidden />Change</> : "View"}</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 ? <p className="px-5 py-6 text-sm text-muted-foreground">Nobody matches “{q}”.</p> : null}
      </div>
      <SalaryDialog row={editing} today={data.today} onClose={() => setEditing(null)} />
    </div>
  );
}

function SalaryDialog({ row, today, onClose }: { row: SalaryRow | null; today: string; onClose: () => void }) {
  const blank = { monthlyGross: "", annualCtc: "", state: "", arrears: false, effectiveFrom: today.slice(0, 10), reason: "", pf: true, esi: true, pt: true, tds: true };
  const [form, setForm] = useState(blank);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<SalaryRow | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const id = row?.employee.id;
  const states = useQuery({ queryKey: ["payroll", "states"], queryFn: () => api<{ allStates: { code: string; name: string }[] }>("/payroll/states"), enabled: !!row });
  const detail = useQuery({ queryKey: ["payroll", "salary", id], queryFn: () => api<SalaryDetail>(`/payroll/salaries/${id}`), enabled: !!id });
  if (row !== shown) {
    setShown(row);
    if (row) { setForm({ ...blank, monthlyGross: row.monthlyGross ? String(row.monthlyGross) : "", annualCtc: row.annualCtc ? String(row.annualCtc) : "" }); setErrors({}); setLoaded(null); }
  }
  // The state named on the current salary carries over to the next one unless it is changed.
  if (detail.data && id && loaded !== id) {
    setLoaded(id);
    if (detail.data.current?.state) setForm((f) => ({ ...f, state: detail.data.current!.state! }));
  }
  const gross = Number(form.monthlyGross);
  const ctc = Number(form.annualCtc);
  const structure = { monthlyGross: gross, pf: form.pf, esi: form.esi, pt: form.pt, tds: form.tds, annualCtc: ctc > 0 ? ctc : null, state: form.state || null };
  const canChange = detail.data?.canChange ?? false;
  const preview = useQuery({ queryKey: ["payroll", "preview", structure], queryFn: () => api<Breakdown & { stateUsed?: StateUsed }>("/payroll/salaries/preview", { method: "POST", body: { ...structure, employeeId: id } }), enabled: !!row && canChange && gross > 0, placeholderData: keepPreviousData, retry: false });
  const save = usePayrollAction(
    () => api<{ startsOn: string; arrears: { amount: number; month: string } | null }>(`/payroll/salaries/${id}`, { method: "POST", body: { ...structure, effectiveFrom: form.effectiveFrom, reason: form.reason, arrears: form.arrears } }),
    (r) => (r.arrears ? `Salary recorded from ${formatDate(r.startsOn)}. Arrears of ${money(r.arrears.amount)} will be paid with ${monthName(r.arrears.month)}.` : `Salary recorded from ${formatDate(r.startsOn)}.`),
  );
  const fromCtc = usePayrollAction(() => api<{ monthlyGross: number }>("/payroll/salaries/from-ctc", { method: "POST", body: { annualCtc: ctc, pf: form.pf, esi: form.esi } }));
  const stateUsed = canChangeState(preview.data?.stateUsed, detail.data?.state);
  const set = (patch: Partial<typeof form>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  const shownBreakdown = canChange ? preview.data : detail.data?.current;
  return (
    <Dialog open={!!row} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (!(gross > 0)) return setErrors({ monthlyGross: "Enter the monthly gross." }); save.mutate(undefined, { onSuccess: onClose, onError: (err) => setErrors(fieldsOf(err)) }); }}>
          <DialogHeader>
            <DialogTitle>{shown?.employee.name}&apos;s salary</DialogTitle>
            <DialogDescription>{canChange ? "A change is recorded as a new entry from the date you give. Earlier entries are kept." : shown?.isSelf ? "You cannot change your own salary. Someone else in payroll must do it." : "You can view salaries but not change them."}</DialogDescription>
          </DialogHeader>
          {canChange ? (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-2 sm:col-span-2 sm:flex-row sm:items-start">
                  <Field className="flex-1" label="CTC a year, ₹" error={errors.annualCtc} hint="Optional. Kept for the record; pay is calculated from the gross."><Input className="h-10" type="number" min={0} step={1} inputMode="decimal" value={form.annualCtc} onChange={(e) => set({ annualCtc: e.target.value })} /></Field>
                  <Button type="button" variant="outline" className="h-10 shrink-0 sm:mt-[1.625rem]" disabled={!(ctc > 0) || fromCtc.isPending} onClick={() => fromCtc.mutate(undefined, { onSuccess: (r) => set({ monthlyGross: String(r.monthlyGross) }) })}>{fromCtc.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Calculator aria-hidden />}Work out gross</Button>
                </div>
                <Field label="Gross a month, ₹" required error={errors.monthlyGross}><Input className="h-10" type="number" min={1} step={1} inputMode="decimal" value={form.monthlyGross} onChange={(e) => set({ monthlyGross: e.target.value })} /></Field>
                <Field label="From" required error={errors.effectiveFrom} hint="A change during a month is paid by the day."><Input type="date" className="h-10" value={form.effectiveFrom} onChange={(e) => set({ effectiveFrom: e.target.value })} /></Field>
                <Field label="State for professional tax" error={errors.state} hint={`Their work location is ${detail.data?.employee.location ?? "…"}.`}>
                  <NativeSelect value={form.state} onChange={(e) => set({ state: e.target.value })}>
                    <option value="">Follow the work location</option>
                    {(states.data?.allStates ?? []).map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
                  </NativeSelect>
                </Field>
              </div>
              <label className="flex items-start gap-2.5 text-sm"><input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={form.arrears} onChange={(e) => set({ arrears: e.target.checked })} /><span>If the date falls in a month already paid, pay the difference as arrears<span className="block text-xs text-muted-foreground">Paid months are never changed. The new salary starts in the first open month and the shortfall is added there as one earning. Only for an increase.</span></span></label>
              <fieldset>
                <legend className="mb-2 text-sm font-medium">Statutory deductions that apply</legend>
                <div className="grid grid-cols-2 gap-2">
                  {([["pf", "Provident fund"], ["esi", "Employee state insurance"], ["pt", "Professional tax and welfare fund"], ["tds", "Income tax (TDS)"]] as const).map(([key, label]) => (
                    <label key={key} className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={form[key]} onChange={(e) => set({ [key]: e.target.checked })} />{label}</label>
                  ))}
                </div>
              </fieldset>
              <Field label="Reason" required error={errors.reason} hint="For example: annual review, promotion, offer letter."><Input className="h-10" maxLength={200} value={form.reason} onChange={(e) => set({ reason: e.target.value })} /></Field>
            </>
          ) : null}
          {shownBreakdown ? (
            <div className="rounded-xl bg-muted/50 px-4 py-3 text-sm">
              <p className="mb-2 text-xs font-semibold text-muted-foreground">A full month at {money(shownBreakdown.monthlyGross)}</p>
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
                <dt>Basic · HRA · special</dt><dd className="text-right tabular-nums">{money(shownBreakdown.components.basic)} · {money(shownBreakdown.components.hra)} · {money(shownBreakdown.components.special)}</dd>
                {shownBreakdown.components.allowances.map((a) => <div key={a.label} className="contents"><dt>{a.label}</dt><dd className="text-right tabular-nums">{money(a.amount)}</dd></div>)}
                {shownBreakdown.deductions.map((d) => <div key={d.code} className="contents"><dt className="text-muted-foreground">{d.label}</dt><dd className="text-right tabular-nums">− {money(d.amount)}</dd></div>)}
                <dt className="font-semibold">Take-home</dt><dd className="text-right font-semibold tabular-nums">{money(shownBreakdown.net)}</dd>
                <dt className="text-muted-foreground">CTC a year, as this organisation defines it</dt><dd className="text-right tabular-nums text-muted-foreground">{money(shownBreakdown.ctc.annual)}</dd>
              </dl>
              {stateUsed ? <p className={cn("mt-2 text-xs", stateUsed.hasRules || !form.pt ? "text-muted-foreground" : "text-status-risk")}>{stateUsed.name ? `State rules: ${stateUsed.name}${stateUsed.from === "salary" ? ", named on the salary" : ", from the work location"}${stateUsed.hasRules ? "" : ". No rules are approved for it, so nothing will be deducted"}.` : "No state applies to their work location, so no professional tax or welfare fund will be deducted. Choose a state above if one should."} Deductions shown are for this month.</p> : null}
              <p className="mt-2 text-xs text-muted-foreground">{ESTIMATE_NOTE}</p>
            </div>
          ) : detail.isPending && row ? <Skeleton className="h-28 rounded-xl" /> : null}
          {detail.data?.history.length ? (
            <div>
              <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground">History</h3>
              <ul className="divide-y text-sm">
                {detail.data.history.map((h) => <li key={h.id} className="flex items-baseline justify-between gap-3 py-1.5"><span>{formatDate(h.effectiveFrom)} <span className="text-xs text-muted-foreground">· {h.reason ?? "No reason given"}{h.by ? ` · ${h.by}` : ""}</span></span><span className="tabular-nums">{money(h.monthlyGross)}</span></li>)}
              </ul>
            </div>
          ) : null}
          {save.error && !Object.keys(errors).length ? <p role="alert" className="text-sm text-destructive">{errorMessage(save.error)}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>{canChange ? "Cancel" : "Close"}</Button>
            {canChange ? <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Record salary</Button> : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The state the live preview used, or failing that the one on record. */
const canChangeState = (preview: StateUsed | undefined, saved: StateUsed | undefined) => preview ?? saved ?? null;

// ── Adjustments and loans ──

interface Adjustment { id: string; month: string; isEarning: boolean; label: string; amount: number; note: string | null; status: "OPEN" | "APPLIED" | "CANCELLED"; by: string | null; employee: Person; canCancel: boolean }
type LoanRow = LoanView & { employee: Person; canCancel: boolean };
interface Found { id: string; fullName: string; jobTitle: string }

function PersonPicker({ person, onPick, error }: { person: Found | null; onPick: (p: Found | null) => void; error?: string }) {
  const [q, setQ] = useState("");
  const search = useQuery({ queryKey: ["employees", "pick", q], queryFn: () => api<{ items: Found[] }>("/employees", { query: { q, pageSize: 6 } }), enabled: !person && q.trim().length >= 2 });
  if (person) return <div className="flex items-center justify-between gap-3 rounded-xl bg-muted/50 px-3.5 py-2.5"><div className="min-w-0"><p className="truncate text-sm font-medium">{person.fullName}</p><p className="truncate text-xs text-muted-foreground">{person.jobTitle}</p></div><Button type="button" size="sm" variant="ghost" onClick={() => { onPick(null); setQ(""); }}>Change</Button></div>;
  return (
    <div>
      <Field label="Person" required error={error}><Input className="h-10" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
      {search.data?.items.length ? <ul className="mt-2 divide-y rounded-xl border">{search.data.items.map((e) => <li key={e.id}><button type="button" className="flex w-full flex-col px-3 py-2 text-left text-sm hover:bg-accent/70" onClick={() => onPick(e)}><span className="font-medium">{e.fullName}</span><span className="text-xs text-muted-foreground">{e.jobTitle}</span></button></li>)}</ul> : q.trim().length >= 2 && search.data ? <p className="mt-2 text-sm text-muted-foreground">Nobody matches “{q}”.</p> : null}
    </div>
  );
}

function Extras() {
  const canPrepare = useCan("payroll:prepare");
  const adjustments = useQuery({ queryKey: ["payroll", "adjustments"], queryFn: () => api<Adjustment[]>("/payroll/adjustments") });
  const loans = useQuery({ queryKey: ["payroll", "loans"], queryFn: () => api<LoanRow[]>("/payroll/loans") });
  const runs = useQuery({ queryKey: ["payroll", "runs"], queryFn: () => api<{ currentMonth: string }>("/payroll/runs") });
  const [adding, setAdding] = useState<"adjustment" | "loan" | null>(null);
  const [cancelling, setCancelling] = useState<Adjustment | null>(null);
  const [stopping, setStopping] = useState<LoanRow | null>(null);
  const cancel = usePayrollAction((id: string) => api(`/payroll/adjustments/${id}/cancel`, { method: "POST" }), "Adjustment cancelled.");
  const stop = usePayrollAction((v: { id: string; reason: string }) => api(`/payroll/loans/${v.id}/cancel`, { method: "POST", body: { reason: v.reason } }), "Deductions stopped.");
  const statusPill = (s: string) => (s === "OPEN" ? pill("Waiting for payroll", "risk") : s === "APPLIED" ? pill("Paid in payroll", "ready") : pill("Cancelled", "muted"));
  return (
    <div className="grid grid-cols-1 gap-5 *:min-w-0 xl:grid-cols-2">
      <Panel title="One-off earnings and deductions" description="Bonuses, reimbursements and recoveries, paid with a month's payroll" bodyClassName="px-0 pb-0" action={canPrepare ? <Button size="sm" variant="outline" onClick={() => setAdding("adjustment")}><Plus aria-hidden />Add</Button> : null}>
        {adjustments.isPending ? <Skeleton className="mx-5 mb-5 h-24" /> : adjustments.error ? <ErrorState message={errorMessage(adjustments.error)} onRetry={() => adjustments.refetch()} /> : adjustments.data.length ? (
          <ul className="divide-y">
            {adjustments.data.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{a.employee.name} <span className="font-normal text-muted-foreground">· {a.label}</span></p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{monthName(a.month)}{a.note ? ` · ${a.note}` : ""}{a.by ? ` · added by ${a.by}` : ""}</p>
                </div>
                <p className="text-sm font-semibold tabular-nums">{a.isEarning ? "+" : "−"} {money(a.amount)}</p>
                {statusPill(a.status)}
                {a.canCancel ? <Button size="sm" variant="ghost" onClick={() => setCancelling(a)}>Cancel</Button> : null}
              </li>
            ))}
          </ul>
        ) : <p className="px-5 pb-5 text-sm text-muted-foreground">Nothing has been added.</p>}
      </Panel>
      <Panel title="Loans and advances" description="Repaid by a fixed deduction each month until cleared" bodyClassName="px-0 pb-0" action={canPrepare ? <Button size="sm" variant="outline" onClick={() => setAdding("loan")}><Plus aria-hidden />Add</Button> : null}>
        {loans.isPending ? <Skeleton className="mx-5 mb-5 h-24" /> : loans.error ? <ErrorState message={errorMessage(loans.error)} onRetry={() => loans.refetch()} /> : loans.data.length ? (
          <ul className="divide-y">
            {loans.data.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{l.employee.name} <span className="font-normal text-muted-foreground">· {l.label}</span></p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{money(l.repaid)} of {money(l.principal)} repaid · {money(l.emi)} a month from {monthName(l.startMonth)}</p>
                </div>
                <p className="text-sm tabular-nums"><span className="font-semibold">{money(l.outstanding)}</span> <span className="text-muted-foreground">left</span></p>
                {l.status === "OPEN" ? pill("Being repaid", "risk") : l.status === "APPLIED" ? pill("Repaid", "ready") : pill("Stopped", "muted")}
                {l.canCancel ? <Button size="sm" variant="ghost" onClick={() => setStopping(l)}>Stop</Button> : null}
              </li>
            ))}
          </ul>
        ) : <p className="px-5 pb-5 text-sm text-muted-foreground">No loans are recorded.</p>}
      </Panel>
      <ExtraDialog kind={adding} currentMonth={runs.data?.currentMonth ?? ""} onClose={() => setAdding(null)} />
      <ConfirmDialog open={!!cancelling} onClose={() => setCancelling(null)} title="Cancel this adjustment?" description={cancelling ? `${cancelling.label} for ${cancelling.employee.name}, ${monthName(cancelling.month)}. If that month has a draft run, recalculate it afterwards.` : undefined} confirmLabel="Cancel adjustment" destructive pending={cancel.isPending} onConfirm={() => cancel.mutate(cancelling!.id, { onSuccess: () => setCancelling(null) })} />
      <ReasonDialog open={!!stopping} onClose={() => setStopping(null)} title={`Stop deductions for ${stopping?.employee.name}'s loan?`} description="Nothing more is deducted. What was already repaid stays on record." label="Why" hint="For example: repaid directly, or written off." confirmLabel="Stop deductions" destructive pending={stop.isPending} onConfirm={(reason) => stop.mutate({ id: stopping!.id, reason }, { onSuccess: () => setStopping(null) })} />
    </div>
  );
}

function ExtraDialog({ kind, currentMonth, onClose }: { kind: "adjustment" | "loan" | null; currentMonth: string; onClose: () => void }) {
  const blank = { month: currentMonth, isEarning: "true", label: "", amount: "", emi: "", note: "" };
  const [form, setForm] = useState(blank);
  const [person, setPerson] = useState<Found | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<typeof kind>(null);
  if (kind !== shown) {
    setShown(kind);
    if (kind) { setForm(blank); setPerson(null); setErrors({}); }
  }
  const loan = shown === "loan";
  const save = usePayrollAction(
    () => api(loan ? "/payroll/loans" : "/payroll/adjustments", { method: "POST", body: loan ? { employeeId: person?.id ?? "", label: form.label, principal: Number(form.amount), emi: Number(form.emi), startMonth: form.month, note: form.note || undefined } : { employeeId: person?.id ?? "", month: form.month, isEarning: form.isEarning === "true", label: form.label, amount: Number(form.amount), note: form.note || undefined } }),
    loan ? "Loan recorded. Repayments start with that month's payroll." : "Added. It is paid with that month's payroll.",
  );
  const set = (patch: Partial<typeof form>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  return (
    <Dialog open={!!kind} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (!person) return setErrors({ employeeId: "Choose a person." }); save.mutate(undefined, { onSuccess: onClose, onError: (err) => setErrors(fieldsOf(err)) }); }}>
          <DialogHeader>
            <DialogTitle>{loan ? "Record a loan or advance" : "Add a one-off earning or deduction"}</DialogTitle>
            <DialogDescription>{loan ? "Record it after the money has been given. NEXORA deducts the repayments; it does not pay out the loan." : "It is included the next time that month is calculated."}</DialogDescription>
          </DialogHeader>
          <PersonPicker person={person} onPick={(p) => { setPerson(p); setErrors({}); }} error={errors.employeeId} />
          {loan ? null : (
            <Field label="Type">
              <NativeSelect value={form.isEarning} onChange={(e) => set({ isEarning: e.target.value })}>
                <option value="true">Earning (bonus, reimbursement)</option>
                <option value="false">Deduction (recovery)</option>
              </NativeSelect>
            </Field>
          )}
          <Field label="What it is" required error={errors.label}><Input className="h-10" maxLength={60} placeholder={loan ? "e.g. Relocation advance" : "e.g. Referral bonus"} value={form.label} onChange={(e) => set({ label: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label={loan ? "Amount lent, ₹" : "Amount, ₹"} required error={errors.amount ?? errors.principal}><Input className="h-10" type="number" min={1} inputMode="decimal" value={form.amount} onChange={(e) => set({ amount: e.target.value })} /></Field>
            {loan ? <Field label="Repaid each month, ₹" required error={errors.emi}><Input className="h-10" type="number" min={1} inputMode="decimal" value={form.emi} onChange={(e) => set({ emi: e.target.value })} /></Field> : null}
            <Field label={loan ? "First repayment" : "Month"} required error={errors.month ?? errors.startMonth}><Input type="month" className="h-10" value={form.month} onChange={(e) => set({ month: e.target.value })} /></Field>
          </div>
          <Field label="Note" error={errors.note}><Input className="h-10" maxLength={200} value={form.note} onChange={(e) => set({ note: e.target.value })} /></Field>
          {save.error && !Object.keys(errors).length ? <p role="alert" className="text-sm text-destructive">{errorMessage(save.error)}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Rates ──

interface Settings {
  basicPercent: number;
  hraPercentOfBasic: number;
  pf: { enabled: boolean; employeeRate: number; employerRate: number; wageCeiling: number };
  esi: { enabled: boolean; employeeRate: number; employerRate: number; grossCeiling: number };
  pt: { enabled: boolean; slabs: { upTo: number | null; amount: number }[] };
  allowances: { label: string; kind: "FIXED" | "PERCENT_OF_BASIC"; value: number }[];
  ctc: { employerPf: boolean; employerEsi: boolean; gratuity: boolean };
  tdsOld: { standardDeduction: number; rebateLimit: number; cessRate: number; slabs: { upTo: number | null; rate: number }[] };
  defaultRegime: "NEW" | "OLD";
  taxLimits: { c80: number; d80: number; nps: number; homeLoanInterest: number };
  hraExemption: { metroPercent: number; otherPercent: number };
  proofsFromMonth: number;
  tds: { enabled: boolean; standardDeduction: number; rebateLimit: number; cessRate: number; slabs: { upTo: number | null; rate: number }[] };
  lopFromAbsence: boolean;
  encashment: { basis: "BASIC" | "GROSS"; divisor: number };
  gratuity: { enabled: boolean; minYears: number };
}

function Rates() {
  const canEdit = useCan("payroll:approve");
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "settings"], queryFn: () => api<Settings>("/payroll/settings") });
  const [draft, setDraft] = useState<Settings | null>(null);
  const [problem, setProblem] = useState<string>();
  const s = draft ?? data;
  const save = usePayrollAction(() => api<Settings>("/payroll/settings", { method: "PUT", body: s }), "Rates saved. They apply the next time a month is calculated.");
  if (isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (error || !s) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const set = (patch: Partial<Settings>) => { setDraft({ ...s, ...patch }); setProblem(undefined); };
  const num = (label: string, value: number, onChange: (n: number) => void, step = 0.01) => <Field label={label}><Input className="h-10" type="number" min={0} step={step} disabled={!canEdit} value={value} onChange={(e) => onChange(Number(e.target.value))} /></Field>;
  const toggle = (label: string, checked: boolean, onChange: (v: boolean) => void) => <label className="flex items-center gap-2.5 text-sm font-medium"><input type="checkbox" className="size-4 accent-primary" disabled={!canEdit} checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
  return (
    <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: () => setDraft(null), onError: (err) => setProblem(Object.values(fieldsOf(err))[0] ?? errorMessage(err)) }); }}>
      <div role="note" className="rounded-xl border border-status-risk/30 bg-status-risk/8 px-4 py-3 text-sm">
        <p className="font-medium">These rates produce estimates.</p>
        <p className="mt-0.5 text-muted-foreground">Provident fund, ESI and income tax rules change by year and have exceptions this does not model (surcharge on very high incomes and marginal relief, among them), and no returns are filed. Have a payroll professional confirm the figures before paying real salaries.{canEdit ? "" : " Only an administrator can change them."}</p>
      </div>
      <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-2">
        <Panel title="Salary split" description="How monthly gross is divided. The rest is a special allowance.">
          <div className="grid grid-cols-2 gap-4">
            {num("Basic, % of gross", s.basicPercent, (n) => set({ basicPercent: n }))}
            {num("HRA, % of basic", s.hraPercentOfBasic, (n) => set({ hraPercentOfBasic: n }))}
          </div>
          <div className="mt-4">{toggle("Days marked absent in attendance are unpaid", s.lopFromAbsence, (v) => set({ lopFromAbsence: v }))}<p className="mt-1 pl-6.5 text-xs text-muted-foreground">Unpaid leave is always unpaid. Absences count only from the day attendance was first used.</p></div>
        </Panel>
        <Panel title="Provident fund" action={toggle("Applies", s.pf.enabled, (v) => set({ pf: { ...s.pf, enabled: v } }))}>
          <div className="grid grid-cols-3 gap-4">
            {num("Employee, %", s.pf.employeeRate, (n) => set({ pf: { ...s.pf, employeeRate: n } }))}
            {num("Employer, %", s.pf.employerRate, (n) => set({ pf: { ...s.pf, employerRate: n } }))}
            {num("Wage ceiling, ₹", s.pf.wageCeiling, (n) => set({ pf: { ...s.pf, wageCeiling: n } }), 1)}
          </div>
        </Panel>
        <Panel title="Employee state insurance" action={toggle("Applies", s.esi.enabled, (v) => set({ esi: { ...s.esi, enabled: v } }))}>
          <div className="grid grid-cols-3 gap-4">
            {num("Employee, %", s.esi.employeeRate, (n) => set({ esi: { ...s.esi, employeeRate: n } }))}
            {num("Employer, %", s.esi.employerRate, (n) => set({ esi: { ...s.esi, employerRate: n } }))}
            {num("Gross ceiling, ₹", s.esi.grossCeiling, (n) => set({ esi: { ...s.esi, grossCeiling: n } }), 1)}
          </div>
        </Panel>
        <Panel title="Allowances" description="Paid out of gross after basic and HRA. What is left is the special allowance." action={canEdit && s.allowances.length < 6 ? <Button type="button" size="sm" variant="outline" onClick={() => set({ allowances: [...s.allowances, { label: "", kind: "FIXED", value: 0 }] })}><Plus aria-hidden />Add</Button> : null}>
          {s.allowances.length ? (
            <ul className="flex flex-col gap-3">
              {s.allowances.map((al, i) => {
                const change = (patch: Partial<Settings["allowances"][number]>) => set({ allowances: s.allowances.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
                return (
                  <li key={i} className="grid grid-cols-[1fr_1fr_6rem_auto] items-end gap-3">
                    <Field label="Name"><Input className="h-10" maxLength={40} disabled={!canEdit} value={al.label} onChange={(e) => change({ label: e.target.value })} /></Field>
                    <Field label="Worked out as">
                      <NativeSelect disabled={!canEdit} value={al.kind} onChange={(e) => change({ kind: e.target.value as "FIXED" | "PERCENT_OF_BASIC" })}>
                        <option value="FIXED">A fixed amount, ₹</option>
                        <option value="PERCENT_OF_BASIC">% of basic</option>
                      </NativeSelect>
                    </Field>
                    {num("Value", al.value, (n) => change({ value: n }))}
                    <Button type="button" size="icon" variant="ghost" className="mb-0.5" aria-label={`Remove ${al.label || "allowance"}`} disabled={!canEdit} onClick={() => set({ allowances: s.allowances.filter((_, j) => j !== i) })}><Trash2 aria-hidden /></Button>
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-sm text-muted-foreground">None. Gross is basic, HRA and a special allowance.</p>}
        </Panel>
        <Panel title="What counts as cost-to-company" description="Used when a yearly CTC is turned into a monthly gross">
          <div className="flex flex-col gap-2.5">
            {toggle("Employer's provident fund contribution", s.ctc.employerPf, (v) => set({ ctc: { ...s.ctc, employerPf: v } }))}
            {toggle("Employer's ESI contribution", s.ctc.employerEsi, (v) => set({ ctc: { ...s.ctc, employerEsi: v } }))}
            {toggle("Gratuity set aside (15 days of basic a year)", s.ctc.gratuity, (v) => set({ ctc: { ...s.ctc, gratuity: v } }))}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">Professional tax and the labour welfare fund are set per state, under State rules.</p>
        </Panel>
        <Panel title="When someone leaves" description="Used in the full-and-final settlement" className="lg:col-span-2">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <Field label="A day of unused leave is paid at">
              <NativeSelect disabled={!canEdit} value={s.encashment.basis} onChange={(e) => set({ encashment: { ...s.encashment, basis: e.target.value as "BASIC" | "GROSS" } })}>
                <option value="BASIC">Basic pay</option>
                <option value="GROSS">Gross pay</option>
              </NativeSelect>
            </Field>
            {num("Divided by, days", s.encashment.divisor, (n) => set({ encashment: { ...s.encashment, divisor: n } }), 1)}
            <div className="flex items-end pb-2.5">{toggle("Pay gratuity", s.gratuity.enabled, (v) => set({ gratuity: { ...s.gratuity, enabled: v } }))}</div>
            {num("After completed years", s.gratuity.minYears, (n) => set({ gratuity: { ...s.gratuity, minYears: n } }), 1)}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">Which leave types are paid out is set on each leave type. Gratuity is fifteen days of basic pay for each year of service.</p>
        </Panel>
        <Panel title="Income tax, new regime" description="Worked out each month from the whole year: paid so far, expected, and already deducted" className="lg:col-span-2" action={toggle("Applies", s.tds.enabled, (v) => set({ tds: { ...s.tds, enabled: v } }))}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {num("Standard deduction, ₹", s.tds.standardDeduction, (n) => set({ tds: { ...s.tds, standardDeduction: n } }), 1)}
            {num("No tax up to taxable income of, ₹", s.tds.rebateLimit, (n) => set({ tds: { ...s.tds, rebateLimit: n } }), 1)}
            {num("Cess, %", s.tds.cessRate, (n) => set({ tds: { ...s.tds, cessRate: n } }))}
          </div>
          <h3 className="mt-5 mb-2 text-xs font-semibold text-muted-foreground">Slabs, by yearly taxable income</h3>
          <ul className="grid grid-cols-1 gap-x-6 gap-y-3 md:grid-cols-2">
            {s.tds.slabs.map((slab, i) => (
              <li key={i} className="grid grid-cols-2 gap-4">
                {slab.upTo === null ? <Field label="Income"><Input className="h-10" disabled value="Above that" /></Field> : num("Up to, ₹", slab.upTo, (n) => set({ tds: { ...s.tds, slabs: s.tds.slabs.map((x, j) => (j === i ? { ...x, upTo: n } : x)) } }), 1)}
                {num("Rate, %", slab.rate, (n) => set({ tds: { ...s.tds, slabs: s.tds.slabs.map((x, j) => (j === i ? { ...x, rate: n } : x)) } }))}
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Income tax, old regime" description="For people who chose it. What they declare comes off before these rates apply." className="lg:col-span-2">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {num("Standard deduction, ₹", s.tdsOld.standardDeduction, (n) => set({ tdsOld: { ...s.tdsOld, standardDeduction: n } }), 1)}
            {num("No tax up to taxable income of, ₹", s.tdsOld.rebateLimit, (n) => set({ tdsOld: { ...s.tdsOld, rebateLimit: n } }), 1)}
            {num("Cess, %", s.tdsOld.cessRate, (n) => set({ tdsOld: { ...s.tdsOld, cessRate: n } }))}
          </div>
          <h3 className="mt-5 mb-2 text-xs font-semibold text-muted-foreground">Slabs, by yearly taxable income</h3>
          <ul className="grid grid-cols-1 gap-x-6 gap-y-3 md:grid-cols-2">
            {s.tdsOld.slabs.map((slab, i) => (
              <li key={i} className="grid grid-cols-2 gap-4">
                {slab.upTo === null ? <Field label="Income"><Input className="h-10" disabled value="Above that" /></Field> : num("Up to, ₹", slab.upTo, (n) => set({ tdsOld: { ...s.tdsOld, slabs: s.tdsOld.slabs.map((x, j) => (j === i ? { ...x, upTo: n } : x)) } }), 1)}
                {num("Rate, %", slab.rate, (n) => set({ tdsOld: { ...s.tdsOld, slabs: s.tdsOld.slabs.map((x, j) => (j === i ? { ...x, rate: n } : x)) } }))}
              </li>
            ))}
          </ul>
          <h3 className="mt-5 mb-2 text-xs font-semibold text-muted-foreground">The most that counts in a year</h3>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {num("Section 80C, ₹", s.taxLimits.c80, (n) => set({ taxLimits: { ...s.taxLimits, c80: n } }), 1)}
            {num("Section 80D, ₹", s.taxLimits.d80, (n) => set({ taxLimits: { ...s.taxLimits, d80: n } }), 1)}
            {num("Pension scheme, ₹", s.taxLimits.nps, (n) => set({ taxLimits: { ...s.taxLimits, nps: n } }), 1)}
            {num("Home loan interest, ₹", s.taxLimits.homeLoanInterest, (n) => set({ taxLimits: { ...s.taxLimits, homeLoanInterest: n } }), 1)}
            {num("Rent exemption cap, metro, % of basic", s.hraExemption.metroPercent, (n) => set({ hraExemption: { ...s.hraExemption, metroPercent: n } }))}
            {num("Rent exemption cap, elsewhere, % of basic", s.hraExemption.otherPercent, (n) => set({ hraExemption: { ...s.hraExemption, otherPercent: n } }))}
          </div>
        </Panel>
        <Panel title="Declarations" description="How people's tax choices are treated" className="lg:col-span-2">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Regime for someone who has not chosen">
              <NativeSelect disabled={!canEdit} value={s.defaultRegime} onChange={(e) => set({ defaultRegime: e.target.value as "NEW" | "OLD" })}>
                <option value="NEW">New regime</option>
                <option value="OLD">Old regime</option>
              </NativeSelect>
            </Field>
            <Field label="Proofs are needed from" hint="From this month until March, only amounts payroll has verified reduce tax.">
              <NativeSelect disabled={!canEdit} value={s.proofsFromMonth} onChange={(e) => set({ proofsFromMonth: Number(e.target.value) })}>
                {["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
              </NativeSelect>
            </Field>
          </div>
        </Panel>
      </div>
      {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
      {canEdit ? <div><Button type="submit" disabled={!draft || save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save rates</Button></div> : null}
    </form>
  );
}
