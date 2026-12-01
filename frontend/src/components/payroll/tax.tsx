"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FileText, Loader2, Paperclip, Plus, ReceiptIndianRupee, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { Field } from "@/components/shared/field";
import { ReasonDialog } from "@/components/shared/dialogs";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { money, usePayrollAction, type TaxWorking } from "@/lib/payroll";
import { cn } from "@/lib/utils";
import { TaxDocuments } from "./outputs";

/** Income-tax declarations: an employee's own, and payroll's review of everyone's. */

type Regime = "NEW" | "OLD";
type ItemStatus = "DECLARED" | "PROOF_SUBMITTED" | "VERIFIED" | "REJECTED";
interface Item { id: string; section: string; sectionName: string; label: string; declared: number; status: ItemStatus; approved: number | null; note: string | null; hasProof: boolean; proofName: string | null; decidedBy: string | null; decidedAt: string | null; counts: number }
interface Estimate { taxForYear: number; taxableIncome: number; reductions: { label: string; amount: number }[] }
interface Declaration {
  employee: { id: string; name: string; jobTitle: string };
  financialYear: string; regime: Regime; regimeChosen: boolean;
  can: { edit: boolean; chooseRegime: boolean; changeRegime: boolean; decide: boolean };
  metro: boolean; items: Item[];
  previous: { employer: string; income: number; tds: number; verified: boolean } | null;
  sections: { code: string; name: string }[];
  limits: { c80: number; d80: number; nps: number; homeLoanInterest: number };
  proofPeriod: boolean; proofsFromMonth: number;
  estimate: { monthlyGross: number; NEW: Estimate; OLD: Estimate } | null;
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const REGIME: Record<Regime, string> = { NEW: "New regime", OLD: "Old regime" };
const STATUS: Record<ItemStatus, { label: string; className: string }> = {
  DECLARED: { label: "Declared, no proof yet", className: "bg-muted text-muted-foreground" },
  PROOF_SUBMITTED: { label: "Proof waiting for payroll", className: "bg-status-risk/14 text-status-risk" },
  VERIFIED: { label: "Verified", className: "bg-status-ready/14 text-status-ready" },
  REJECTED: { label: "Not accepted", className: "bg-status-blocked/14 text-status-blocked" },
};
const pill = (text: string, className: string) => <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap", className)}>{text}</span>;
const fieldsOf = (err: unknown) => (err instanceof ApiError ? (err.fields ?? {}) : {});
const proofHref = (employeeId: string, itemId: string) => `/api/payroll/tax/employees/${employeeId}/items/${itemId}/proof`;
const ProofLink = ({ employeeId, item }: { employeeId: string; item: Item }) =>
  item.hasProof ? <a href={proofHref(employeeId, item.id)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"><FileText className="size-3.5" aria-hidden />{item.proofName ?? "Proof"}</a> : <span className="text-xs text-muted-foreground">No proof attached</span>;

/** How one month's tax was arrived at. Shown on a payslip. */
export function TaxWorkingView({ tax, thisMonth }: { tax: TaxWorking; thisMonth: number }) {
  const row = (label: string, value: string, strong = false) => <div key={label} className="contents"><dt className={strong ? "font-medium" : "text-muted-foreground"}>{label}</dt><dd className={cn("text-right tabular-nums", strong && "font-medium")}>{value}</dd></div>;
  return (
    <section className="mt-5 border-t pt-5 text-sm print:break-inside-avoid">
      <h2 className="mb-2 text-xs font-semibold text-muted-foreground">How this month&apos;s income tax was worked out · {REGIME[tax.regime].toLowerCase()}</h2>
      <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1">
        {row("Expected income for the financial year", money(tax.income))}
        {tax.reductions.map((r) => row(`Less: ${r.label.toLowerCase()}`, `− ${money(r.amount)}`))}
        {row("Taxable income", money(tax.taxableIncome), true)}
        {row("Tax for the year, with cess", money(tax.taxForYear))}
        {row("Already deducted this year", `− ${money(tax.alreadyDeducted)}`)}
        {row(`Left, spread over ${tax.monthsLeft} ${tax.monthsLeft === 1 ? "month" : "months"}`, money(Math.max(0, tax.taxForYear - tax.alreadyDeducted)))}
        {row("Deducted this month", money(thisMonth), true)}
      </dl>
      {tax.assumedMonths > 0 ? <p className="mt-2 text-xs text-muted-foreground">Earlier months of this year were paid before payroll was run here. They are taken as paid at the current salary, with their share of the tax already deducted.</p> : null}
    </section>
  );
}

// ── The employee's own declaration ──

interface Row { key: string; id?: string; section: string; label: string; declared: string }
interface Form { regime: Regime; metro: boolean; rows: Row[]; previous: { employer: string; income: string; tds: string } | null }
const toForm = (d: Declaration): Form => ({
  regime: d.regime, metro: d.metro,
  rows: d.items.map((i) => ({ key: i.id, id: i.id, section: i.section, label: i.label, declared: String(i.declared) })),
  previous: d.previous ? { employer: d.previous.employer, income: String(d.previous.income), tds: String(d.previous.tds) } : null,
});

export function MyTax() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "tax", "me"], queryFn: () => api<({ linked: true } & Declaration) | { linked: false }>("/payroll/tax/me") });
  const [draft, setDraft] = useState<Form | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const fileInput = useRef<HTMLInputElement>(null);
  const [proofFor, setProofFor] = useState<string | null>(null);
  const form = draft ?? (data?.linked ? toForm(data) : null);
  const save = usePayrollAction(
    () => api("/payroll/tax/me", { method: "PUT", body: { regime: form!.regime, metro: form!.metro, items: form!.rows.map((r) => ({ id: r.id, section: r.section, label: r.label, declared: Number(r.declared) })), previous: form!.previous ? { employer: form!.previous.employer, income: Number(form!.previous.income), tds: Number(form!.previous.tds) } : null } }),
    "Saved. It applies the next time payroll is calculated.",
  );
  const attach = usePayrollAction((v: { itemId: string; file: File }) => { const body = new FormData(); body.append("file", v.file); return api(`/payroll/tax/me/items/${v.itemId}/proof`, { method: "POST", body }); }, "Proof attached. Payroll has been asked to verify it.");
  const back = <Link href="/pay" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" aria-hidden />My pay</Link>;
  if (isPending) return <>{back}<Skeleton className="h-96 rounded-2xl" /></>;
  if (error) return <>{back}<div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;
  if (!data.linked || !form) return <>{back}<div className="panel"><EmptyState icon={ReceiptIndianRupee} title="This login has no pay record" description="A tax declaration belongs to an employee record, and this account is not linked to one." /></div></>;

  const d = data;
  const set = (patch: Partial<Form>) => { setDraft({ ...form, ...patch }); setErrors({}); };
  const setRow = (key: string, patch: Partial<Row>) => set({ rows: form.rows.map((r) => (r.key === key ? { ...r, ...patch } : r)) });
  const saved = (id?: string) => d.items.find((i) => i.id === id);
  const firstError = Object.entries(errors).find(([k]) => k !== "regime")?.[1];
  return (
    <>
      {back}
      <PageHeader title={`Tax declaration, ${d.financialYear}`} description="Your regime and what you expect to claim this financial year. Only you and payroll can see this." />
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (form.rows.some((r) => !(Number(r.declared) > 0) || r.label.trim().length < 2)) return setErrors({ items: "Give every line a description and an amount, or remove it." });
          save.mutate(undefined, { onSuccess: () => setDraft(null), onError: (err) => setErrors(Object.keys(fieldsOf(err)).length ? fieldsOf(err) : { form: errorMessage(err) }) });
        }}
      >
        <Panel title="Regime" description={d.can.chooseRegime ? "Choose once for the year. After you save, only payroll can change it." : "You have chosen for this year. Ask payroll if it needs to change."}>
          <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2" disabled={!d.can.chooseRegime}>
            <legend className="sr-only">Tax regime</legend>
            {(["NEW", "OLD"] as const).map((r) => (
              <label key={r} className={cn("flex cursor-pointer flex-col gap-1 rounded-xl border p-4 transition-colors duration-150", form.regime === r ? "border-primary bg-primary/8" : "hover:bg-accent/50", !d.can.chooseRegime && "cursor-default")}>
                <span className="flex items-center gap-2.5 text-sm font-semibold"><input type="radio" name="regime" className="size-4 accent-primary" checked={form.regime === r} onChange={() => set({ regime: r })} />{REGIME[r]}</span>
                <span className="text-sm text-muted-foreground">{r === "NEW" ? "Lower rates. Only the standard deduction comes off." : "Higher rates. Rent, investments and insurance you declare come off, once verified."}</span>
                {d.estimate ? <span className="mt-1 text-sm">About <span className="font-semibold tabular-nums">{money(d.estimate[r].taxForYear)}</span> for a full year at your current salary{r === "OLD" ? ", if everything below is verified" : ""}</span> : null}
              </label>
            ))}
          </fieldset>
          {errors.regime ? <p role="alert" className="mt-2 text-sm text-destructive">{errors.regime}</p> : null}
          <p className="mt-3 text-xs text-muted-foreground">These are estimates from the rates your organisation has set, to help you compare. They are not tax advice.</p>
        </Panel>

        <Panel
          title="What you expect to claim"
          description={form.regime === "NEW" ? "The new regime does not use these. Anything you add is kept but not counted." : d.proofPeriod ? `It is the proof period: only lines payroll has verified count now.` : `Declared amounts count until ${MONTH_NAMES[d.proofsFromMonth - 1]}. From then, only lines payroll has verified against a proof count.`}
          action={<Button type="button" size="sm" variant="outline" disabled={form.rows.length >= 20} onClick={() => set({ rows: [...form.rows, { key: crypto.randomUUID(), section: "C80", label: "", declared: "" }] })}><Plus aria-hidden />Add a line</Button>}
        >
          {form.rows.length ? (
            <ul className="flex flex-col divide-y">
              {form.rows.map((r, i) => {
                const item = saved(r.id);
                const changed = item && (item.section !== r.section || item.label !== r.label || String(item.declared) !== r.declared);
                return (
                  <li key={r.key} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.2fr_1.4fr_9rem_auto] sm:items-end">
                      <Field label="Type"><NativeSelect value={r.section} onChange={(e) => setRow(r.key, { section: e.target.value })}>{d.sections.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}</NativeSelect></Field>
                      <Field label="What it is"><Input className="h-10" maxLength={80} placeholder="e.g. PPF deposit" value={r.label} onChange={(e) => setRow(r.key, { label: e.target.value })} /></Field>
                      <Field label="Yearly amount, ₹"><Input className="h-10" type="number" min={1} step={1} inputMode="decimal" value={r.declared} onChange={(e) => setRow(r.key, { declared: e.target.value })} /></Field>
                      <Button type="button" size="icon" variant="ghost" className="mb-0.5" aria-label={`Remove line ${i + 1}`} onClick={() => set({ rows: form.rows.filter((x) => x.key !== r.key) })}><Trash2 aria-hidden /></Button>
                    </div>
                    {item ? (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        {pill(STATUS[item.status].label, STATUS[item.status].className)}
                        <span className="text-xs text-muted-foreground">Counts for {money(item.counts)} today{item.status === "VERIFIED" && item.approved !== item.declared ? ` (${money(item.approved ?? 0)} accepted)` : ""}{item.note ? ` · ${item.decidedBy ?? "Payroll"}: ${item.note}` : ""}</span>
                        <ProofLink employeeId={d.employee.id} item={item} />
                        <Button type="button" size="sm" variant="ghost" disabled={attach.isPending || !!draft} title={draft ? "Save your changes first" : undefined} onClick={() => { setProofFor(item.id); fileInput.current?.click(); }}>{attach.isPending && proofFor === item.id ? <Loader2 className="animate-spin" aria-hidden /> : <Paperclip aria-hidden />}{item.hasProof ? "Replace proof" : "Attach proof"}</Button>
                        {changed ? <span className="text-xs text-status-risk">Changing this line sends it back to payroll for verification.</span> : null}
                      </div>
                    ) : <p className="text-xs text-muted-foreground">Save first, then attach the proof.</p>}
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-sm text-muted-foreground">Nothing declared. Your provident fund contribution is counted under section 80C automatically.</p>}
          <label className="mt-4 flex items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={form.metro} onChange={(e) => set({ metro: e.target.checked })} />The rent is for a home in Delhi, Mumbai, Kolkata or Chennai</label>
          <p className="mt-3 text-xs text-muted-foreground">Limits for the year: section 80C {money(d.limits.c80)} including provident fund, section 80D {money(d.limits.d80)}, pension scheme {money(d.limits.nps)}, home loan interest {money(d.limits.homeLoanInterest)}. Amounts above a limit are not counted.</p>
          <input ref={fileInput} type="file" accept="application/pdf,image/png,image/jpeg" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file && proofFor) attach.mutate({ itemId: proofFor, file }); }} />
        </Panel>

        <Panel
          title="Income from a previous employer this year"
          description="If you joined after April. The income counts at once; the tax they deducted counts once payroll has verified it."
          action={form.previous ? <Button type="button" size="sm" variant="ghost" onClick={() => set({ previous: null })}>Remove</Button> : <Button type="button" size="sm" variant="outline" onClick={() => set({ previous: { employer: "", income: "", tds: "" } })}><Plus aria-hidden />Add</Button>}
        >
          {form.previous ? (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Field label="Employer" required><Input className="h-10" maxLength={80} value={form.previous.employer} onChange={(e) => set({ previous: { ...form.previous!, employer: e.target.value } })} /></Field>
                <Field label="Income from April until you left, ₹" required><Input className="h-10" type="number" min={0} step={1} inputMode="decimal" value={form.previous.income} onChange={(e) => set({ previous: { ...form.previous!, income: e.target.value } })} /></Field>
                <Field label="Tax they deducted, ₹" required><Input className="h-10" type="number" min={0} step={1} inputMode="decimal" value={form.previous.tds} onChange={(e) => set({ previous: { ...form.previous!, tds: e.target.value } })} /></Field>
              </div>
              {d.previous ? <div className="mt-3">{d.previous.verified ? pill("Verified by payroll", STATUS.VERIFIED.className) : pill("Waiting for payroll to verify", STATUS.PROOF_SUBMITTED.className)}</div> : null}
            </>
          ) : <p className="text-sm text-muted-foreground">Nothing recorded.</p>}
        </Panel>

        {firstError ? <p role="alert" className="text-sm text-destructive">{firstError}</p> : null}
        <div><Button type="submit" disabled={!draft || save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save declaration</Button></div>
      </form>
      <div className="mt-5"><TaxDocuments employeeId="me" /></div>
    </>
  );
}

// ── Payroll's review ──

interface ListRow { employee: { id: string; name: string; jobTitle: string; status: string }; regime: Regime; chosen: boolean; isSelf: boolean; lines: number; toVerify: number; withoutProof: number }

export function TaxDeclarations() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "tax", "list"], queryFn: () => api<{ financialYear: string; proofPeriod: boolean; proofsFromMonth: number; defaultRegime: Regime; canDecide: boolean; items: ListRow[] }>("/payroll/tax/declarations") });
  const [open, setOpen] = useState<ListRow | null>(null);
  if (isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const waiting = data.items.reduce((n, r) => n + r.toVerify, 0);
  const rows = [...data.items].sort((a, b) => b.toVerify - a.toVerify || a.employee.name.localeCompare(b.employee.name));
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        Financial year {data.financialYear}. {waiting ? <span className="text-status-risk">{waiting} {waiting === 1 ? "proof is" : "proofs are"} waiting to be verified.</span> : "Nothing is waiting to be verified."}{" "}
        {data.proofPeriod ? "It is the proof period: unverified amounts no longer reduce anyone's tax." : `Declared amounts count until ${MONTH_NAMES[data.proofsFromMonth - 1]}; after that only verified ones do.`}
      </p>
      <div className="panel relative overflow-x-auto">
        <table className="w-full min-w-[44rem] text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="py-2.5 pr-3 pl-5 text-left font-medium">Employee</th>
              <th scope="col" className="px-3 py-2.5 text-left font-medium">Regime</th>
              <th scope="col" className="px-3 py-2.5 text-right font-medium">Lines</th>
              <th scope="col" className="px-3 py-2.5 text-right font-medium">To verify</th>
              <th scope="col" className="px-3 py-2.5 text-right font-medium">Without proof</th>
              <th scope="col" className="py-2.5 pr-5 pl-3"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.employee.id} className="border-b last:border-0">
                <th scope="row" className="py-2.5 pr-3 pl-5 text-left font-normal"><span className="block font-medium">{r.employee.name}</span><span className="block text-xs text-muted-foreground">{r.employee.jobTitle}</span></th>
                <td className="px-3 py-2.5">{REGIME[r.regime]}{r.chosen ? "" : <span className="text-xs text-muted-foreground"> · not chosen, default</span>}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{r.lines || "—"}</td>
                <td className={cn("px-3 py-2.5 text-right tabular-nums", r.toVerify && "font-semibold text-status-risk")}>{r.toVerify || "—"}</td>
                <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{r.withoutProof || "—"}</td>
                <td className="py-1.5 pr-5 pl-3 text-right"><Button size="sm" variant="ghost" onClick={() => setOpen(r)}>{r.toVerify && data.canDecide && !r.isSelf ? "Review" : "View"}</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ReviewDialog row={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function ReviewDialog({ row, onClose }: { row: ListRow | null; onClose: () => void }) {
  const id = row?.employee.id;
  const { data: d, error, isPending } = useQuery({ queryKey: ["payroll", "tax", "employee", id], queryFn: () => api<Declaration>(`/payroll/tax/employees/${id}`), enabled: !!id });
  const [verifying, setVerifying] = useState<Item | null>(null);
  const [rejecting, setRejecting] = useState<Item | null>(null);
  const [regime, setRegime] = useState(false);
  const [approved, setApproved] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const decide = usePayrollAction((v: { itemId: string; decision: "VERIFY" | "REJECT"; approved?: number; note?: string }) => api(`/payroll/tax/employees/${id}/items/${v.itemId}/decide`, { method: "POST", body: { decision: v.decision, approved: v.approved, note: v.note || undefined } }), "Recorded. The employee has been told.");
  const previous = usePayrollAction(() => api(`/payroll/tax/employees/${id}/previous/verify`, { method: "POST" }), "Verified. The tax they deducted now counts.");
  const change = usePayrollAction((reason: string) => api(`/payroll/tax/employees/${id}/regime`, { method: "POST", body: { regime: d?.regime === "NEW" ? "OLD" : "NEW", reason } }), "Regime changed. The employee has been told.");
  const other = d?.regime === "NEW" ? "OLD" : "NEW";
  return (
    <>
      <Dialog open={!!row && !verifying} onOpenChange={(o) => !o && !rejecting && !regime && onClose()}>
        <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{row?.employee.name}&apos;s tax declaration</DialogTitle>
            <DialogDescription>{d ? `${d.financialYear} · ${REGIME[d.regime]}${d.regimeChosen ? "" : " (not chosen, default)"}. Opening a proof is recorded.` : "Loading…"}</DialogDescription>
          </DialogHeader>
          {isPending && row ? <Skeleton className="h-40 rounded-xl" /> : error ? <ErrorState message={errorMessage(error)} /> : d ? (
            <div className="flex flex-col gap-5">
              {d.regime === "NEW" && d.items.length ? <p className="rounded-xl bg-muted/50 px-4 py-3 text-sm text-muted-foreground">They are on the new regime, so these lines do not reduce their tax.</p> : null}
              {d.items.length ? (
                <ul className="flex flex-col divide-y">
                  {d.items.map((i) => (
                    <li key={i.id} className="flex flex-col gap-2 py-3.5 first:pt-0">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                        <p className="text-sm font-medium">{i.label} <span className="font-normal text-muted-foreground">· {i.sectionName}</span></p>
                        <p className="text-sm tabular-nums">{money(i.declared)} <span className="text-muted-foreground">declared</span>{i.status === "VERIFIED" ? <> · <span className="font-semibold">{money(i.approved ?? 0)}</span> <span className="text-muted-foreground">accepted</span></> : null}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        {pill(STATUS[i.status].label, STATUS[i.status].className)}
                        <ProofLink employeeId={d.employee.id} item={i} />
                        {i.decidedBy ? <span className="text-xs text-muted-foreground">{i.decidedBy}{i.decidedAt ? `, ${formatDate(i.decidedAt)}` : ""}{i.note ? `: ${i.note}` : ""}</span> : null}
                        {d.can.decide && i.status !== "VERIFIED" ? (
                          <span className="ml-auto flex gap-2">
                            {i.status !== "REJECTED" ? <Button size="sm" variant="outline" onClick={() => setRejecting(i)}>Reject</Button> : null}
                            <Button size="sm" disabled={!i.hasProof} title={i.hasProof ? undefined : "There is no proof to check it against"} onClick={() => { setVerifying(i); setApproved(String(i.declared)); setNote(""); setErrors({}); }}>Verify</Button>
                          </span>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted-foreground">Nothing has been declared.</p>}
              {d.previous ? (
                <div className="rounded-xl bg-muted/50 px-4 py-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="font-medium">Previous employer: {d.previous.employer}</p>
                    {d.previous.verified ? pill("Verified", STATUS.VERIFIED.className) : d.can.decide ? <Button size="sm" disabled={previous.isPending} onClick={() => previous.mutate()}>{previous.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Verify these figures</Button> : pill("Not verified", STATUS.PROOF_SUBMITTED.className)}
                  </div>
                  <p className="mt-1 text-muted-foreground">Income {money(d.previous.income)} · tax deducted {money(d.previous.tds)}. Check them against Form 12B or their last payslip before verifying.</p>
                </div>
              ) : null}
              {row ? <TaxDocuments employeeId={row.employee.id} bare /> : null}
              {!d.can.decide && row?.isSelf ? <p className="text-sm text-muted-foreground">This is your own declaration. Someone else in payroll must decide it.</p> : null}
            </div>
          ) : null}
          <DialogFooter>
            {d?.can.changeRegime ? <Button variant="outline" onClick={() => setRegime(true)}>Change to the {REGIME[other].toLowerCase()}</Button> : null}
            <Button variant="outline" onClick={onClose}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!verifying} onOpenChange={(o) => !o && !decide.isPending && setVerifying(null)}>
        <DialogContent className="glass sm:max-w-md">
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); decide.mutate({ itemId: verifying!.id, decision: "VERIFY", approved: Number(approved), note }, { onSuccess: () => setVerifying(null), onError: (err) => setErrors(Object.keys(fieldsOf(err)).length ? fieldsOf(err) : { form: errorMessage(err) }) }); }}>
            <DialogHeader>
              <DialogTitle>Verify “{verifying?.label}”</DialogTitle>
              <DialogDescription>Open the proof and accept only what it supports. {verifying ? `${money(verifying.declared)} was declared.` : ""}</DialogDescription>
            </DialogHeader>
            {verifying && d ? <ProofLink employeeId={d.employee.id} item={verifying} /> : null}
            <Field label="Amount the proof supports, ₹" required error={errors.approved}><Input className="h-10" type="number" min={1} step={1} inputMode="decimal" value={approved} onChange={(e) => { setApproved(e.target.value); setErrors({}); }} /></Field>
            <Field label="Note" error={errors.note} hint="Needed when you accept less than was declared."><Input className="h-10" maxLength={300} value={note} onChange={(e) => { setNote(e.target.value); setErrors({}); }} /></Field>
            {errors.form ? <p role="alert" className="text-sm text-destructive">{errors.form}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={decide.isPending} onClick={() => setVerifying(null)}>Cancel</Button>
              <Button type="submit" disabled={decide.isPending}>{decide.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Verify</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <ReasonDialog open={!!rejecting} onClose={() => setRejecting(null)} title={`Reject “${rejecting?.label}”?`} description="It will count for nothing. The employee is told why and can correct it." label="Why" confirmLabel="Reject" destructive pending={decide.isPending} onConfirm={(reason) => decide.mutate({ itemId: rejecting!.id, decision: "REJECT", note: reason }, { onSuccess: () => setRejecting(null) })} />
      <ReasonDialog open={regime} onClose={() => setRegime(false)} title={`Move ${row?.employee.name} to the ${REGIME[other].toLowerCase()}?`} description="It applies from the next payroll calculation, and the rest of the year's tax is recalculated. The employee is told." label="Why" hint="For example: written request from the employee." confirmLabel="Change regime" pending={change.isPending} onConfirm={(reason) => change.mutate(reason, { onSuccess: () => setRegime(false) })} />
    </>
  );
}
