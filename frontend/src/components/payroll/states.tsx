"use client";

import { useQuery } from "@tanstack/react-query";
import { BadgeCheck, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ConfirmDialog, ReasonDialog } from "@/components/shared/dialogs";
import { Panel } from "@/components/shared/panel";
import { ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { money, monthName, usePayrollAction } from "@/lib/payroll";
import { cn } from "@/lib/utils";

/** Rules that depend on where someone works: professional tax and the labour welfare fund. */

interface Slab { upTo: number | null; amount: number; monthAmounts: { month: number; amount: number }[] }
interface StateRules {
  pt: { enabled: boolean; frequency: "MONTHLY" | "HALF_YEARLY"; slabs: Slab[]; deductIn: number[] };
  lwf: { enabled: boolean; employee: number; employer: number; months: number[] };
}
interface Rule {
  id: string; state: string; effectiveFrom: string; data: StateRules; source: string; status: "PROPOSED" | "APPROVED" | "REJECTED" | "WITHDRAWN"; isDemo: boolean;
  proposedBy: string | null; decidedBy: string | null; decidedAt: string | null; decisionNote: string | null;
  confirmedBy: string | null; confirmedAt: string | null; confirmationNote: string | null; confirmed: boolean;
  can: { decide: boolean; proposedByYou: boolean; withdraw: boolean; confirm: boolean };
}
interface StateView { code: string; name: string; people: number; inForce: Rule | null; upcoming: Rule[]; pending: Rule[]; history: Rule[] }
interface StatesData {
  currentMonth: string; financialYear: string; canPropose: boolean; canApprove: boolean;
  allStates: { code: string; name: string }[];
  locations: { name: string; state: string | null; stateName: string | null; listed: boolean; people: number }[];
  states: StateView[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthList = (months: number[]) => [...months].sort((a, b) => a - b).map((m) => MONTHS[m - 1]).join(", ");
const fieldsOf = (err: unknown) => (err instanceof ApiError ? (err.fields ?? {}) : {});
const pill = (text: string, tone: "muted" | "ready" | "risk") => <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap", tone === "ready" ? "bg-status-ready/14 text-status-ready" : tone === "risk" ? "bg-status-risk/14 text-status-risk" : "bg-muted text-muted-foreground")}>{text}</span>;

/** A state's rules in words, so they can be checked against the notification they came from. */
function RuleSummary({ data }: { data: StateRules }) {
  const { pt, lwf } = data;
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      <div>
        <dt className="text-xs font-semibold text-muted-foreground">Professional tax</dt>
        <dd className="mt-1">
          {pt.enabled ? (
            <>
              <p className="text-muted-foreground">{pt.frequency === "MONTHLY" ? "Each month, by that month's pay" : `Half-yearly, by six months' pay. Deducted in ${monthList(pt.deductIn)}`}</p>
              <ul className="mt-1.5 flex flex-col gap-0.5 tabular-nums">
                {pt.slabs.map((s, i) => (
                  <li key={i} className="flex justify-between gap-3">
                    <span>{s.upTo === null ? "Above that" : `Up to ${money(s.upTo)}`}</span>
                    <span>{s.amount ? money(s.amount) : "Nil"}{s.monthAmounts.map((m) => `, ${money(m.amount)} in ${MONTHS[m.month - 1]}`).join("")}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : <p className="text-muted-foreground">Not deducted in this state.</p>}
        </dd>
      </div>
      <div>
        <dt className="text-xs font-semibold text-muted-foreground">Labour welfare fund</dt>
        <dd className="mt-1">{lwf.enabled ? <p>Employee {money(lwf.employee)}, employer {money(lwf.employer)} <span className="text-muted-foreground">in {monthList(lwf.months)}</span></p> : <p className="text-muted-foreground">Not deducted in this state.</p>}</dd>
      </div>
    </dl>
  );
}

export function States() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "states"], queryFn: () => api<StatesData>("/payroll/states") });
  const [editing, setEditing] = useState<{ state: StateView | null } | null>(null);
  const [rejecting, setRejecting] = useState<Rule | null>(null);
  const [approving, setApproving] = useState<Rule | null>(null);
  const [confirming, setConfirming] = useState<Rule | null>(null);
  const place = usePayrollAction((v: { name: string; state: string | null }) => api("/payroll/locations", { method: "PUT", body: v }), "Saved. It applies the next time a month is calculated.");
  const decide = usePayrollAction((v: { id: string; decision: "APPROVE" | "REJECT"; note?: string }) => api(`/payroll/states/rules/${v.id}/decide`, { method: "POST", body: { decision: v.decision, note: v.note } }), "Decision recorded.");
  const withdraw = usePayrollAction((id: string) => api(`/payroll/states/rules/${id}/withdraw`, { method: "POST" }), "Proposal withdrawn.");
  const confirm = usePayrollAction((v: { id: string; note: string }) => api(`/payroll/states/rules/${v.id}/confirm`, { method: "POST", body: { note: v.note } }), "Recorded as confirmed.");
  if (isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const stateName = (code: string) => data.allStates.find((s) => s.code === code)?.name ?? code;
  const unassigned = data.locations.filter((l) => !l.listed);

  return (
    <div className="flex flex-col gap-5">
      <div role="note" className="rounded-xl border border-status-risk/30 bg-status-risk/8 px-4 py-3 text-sm">
        <p className="font-medium">Professional tax and the labour welfare fund depend on the state someone works in.</p>
        <p className="mt-0.5 text-muted-foreground">Payroll proposes a state&apos;s figures with their source; an administrator who did not propose them approves. Rules marked “not confirmed” have not been checked by anyone for {data.financialYear}, and each payroll run that uses them says so. Provident fund, ESI and income tax are the same everywhere and are set under Rates.</p>
      </div>

      <Panel title="Work locations" description="The state whose rules apply to people at each location" bodyClassName="px-0 pb-0">
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[32rem] text-sm">
            <thead className="border-b text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="py-2.5 pr-3 pl-5 text-left font-medium">Location</th>
                <th scope="col" className="px-3 py-2.5 text-right font-medium">People</th>
                <th scope="col" className="py-2.5 pr-5 pl-3 text-left font-medium">State</th>
              </tr>
            </thead>
            <tbody>
              {data.locations.map((l) => (
                <tr key={l.name} className="border-b last:border-0">
                  <th scope="row" className="py-2.5 pr-3 pl-5 text-left font-medium">{l.name}{l.listed ? null : <span className="ml-2 font-normal text-status-risk">Not assigned</span>}</th>
                  <td className="px-3 py-2.5 text-right tabular-nums">{l.people}</td>
                  <td className="py-1.5 pr-5 pl-3">
                    {data.canApprove ? (
                      <NativeSelect aria-label={`State for ${l.name}`} className="h-9 max-w-64" disabled={place.isPending} value={l.state ?? ""} onChange={(e) => place.mutate({ name: l.name, state: e.target.value || null })}>
                        <option value="">No state (outside India, or remote)</option>
                        {data.allStates.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
                      </NativeSelect>
                    ) : <span className={l.state ? "" : "text-muted-foreground"}>{l.stateName ?? "No state (outside India, or remote)"}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="border-t px-5 py-3 text-xs text-muted-foreground">
          {unassigned.length ? `${unassigned.length} ${unassigned.length === 1 ? "location has" : "locations have"} not been assigned. ` : ""}
          For someone at a location with no state, name the state on their salary record. Otherwise nothing is deducted and their payslip is flagged.{data.canApprove ? "" : " Only an administrator can change a location's state."}
        </p>
      </Panel>

      {data.states.map((s) => (
        <Panel
          key={s.code}
          title={s.name}
          description={`${s.people} ${s.people === 1 ? "person" : "people"} at locations in this state${s.inForce ? ` · in force since ${monthName(s.inForce.effectiveFrom)}` : ""}`}
          action={<div className="flex flex-wrap items-center justify-end gap-2">
            {s.inForce ? (s.inForce.confirmed ? pill(`Confirmed for ${data.financialYear}`, "ready") : pill(`Not confirmed for ${data.financialYear}`, "risk")) : pill("No rules in force", "risk")}
            {s.inForce?.can.confirm && !s.inForce.confirmed ? <Button size="sm" variant="outline" onClick={() => setConfirming(s.inForce)}><BadgeCheck aria-hidden />Confirm</Button> : null}
            {data.canPropose && !s.pending.length ? <Button size="sm" variant="outline" onClick={() => setEditing({ state: s })}><Pencil aria-hidden />Propose a change</Button> : null}
          </div>}
        >
          {s.inForce ? (
            <>
              <RuleSummary data={s.inForce.data} />
              <p className="mt-4 text-xs text-muted-foreground">
                Source: {s.inForce.source}
                {s.inForce.confirmedAt ? ` · Last confirmed by ${s.inForce.confirmedBy ?? "someone"} on ${formatDate(s.inForce.confirmedAt)}${s.inForce.confirmationNote ? ` (“${s.inForce.confirmationNote}”)` : ""}` : " · Nobody has confirmed these figures"}
                {s.inForce.isDemo ? " · Demo data" : ""}
              </p>
            </>
          ) : <p className="text-sm text-muted-foreground">Nothing is deducted for people in this state until rules are approved.</p>}

          {s.upcoming.map((u) => (
            <div key={u.id} className="mt-4 rounded-xl bg-muted/50 px-4 py-3">
              <p className="mb-2 text-sm font-medium">From {monthName(u.effectiveFrom)} <span className="font-normal text-muted-foreground">· approved by {u.decidedBy ?? "an administrator"}</span></p>
              <RuleSummary data={u.data} />
            </div>
          ))}

          {s.pending.map((p) => (
            <div key={p.id} className="mt-4 rounded-xl border border-status-risk/30 bg-status-risk/8 px-4 py-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">Proposed from {monthName(p.effectiveFrom)} <span className="font-normal text-muted-foreground">· by {p.proposedBy ?? "payroll"}</span></p>
                <div className="flex flex-wrap gap-2">
                  {p.can.decide ? (
                    <>
                      <Button size="sm" variant="outline" onClick={() => setRejecting(p)}>Reject</Button>
                      <Button size="sm" onClick={() => setApproving(p)}>Approve</Button>
                    </>
                  ) : p.can.proposedByYou ? <span className="text-xs text-muted-foreground">You proposed this, so someone else must approve it.</span> : <span className="text-xs text-muted-foreground">Waiting for an administrator.</span>}
                  {p.can.withdraw ? <Button size="sm" variant="ghost" disabled={withdraw.isPending} onClick={() => withdraw.mutate(p.id)}>Withdraw</Button> : null}
                </div>
              </div>
              <RuleSummary data={p.data} />
              <p className="mt-3 text-xs text-muted-foreground">Source: {p.source}</p>
            </div>
          ))}

          {s.history.length ? (
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer text-xs font-semibold text-muted-foreground">Earlier versions and decisions ({s.history.length})</summary>
              <ul className="mt-2 divide-y">
                {s.history.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
                    <span>From {monthName(h.effectiveFrom)} <span className="text-xs text-muted-foreground">· {h.source}</span></span>
                    <span className="text-xs text-muted-foreground">{h.status === "APPROVED" ? `Approved${h.decidedBy ? ` by ${h.decidedBy}` : ""}` : h.status === "REJECTED" ? `Rejected${h.decisionNote ? `: ${h.decisionNote}` : ""}` : "Withdrawn"}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </Panel>
      ))}

      {data.canPropose ? <div><Button variant="outline" onClick={() => setEditing({ state: null })}><Plus aria-hidden />Add rules for another state</Button></div> : null}

      <RuleDialog target={editing} data={data} onClose={() => setEditing(null)} />
      <ConfirmDialog open={!!approving} onClose={() => setApproving(null)} title={approving ? `Approve the rules for ${stateName(approving.state)}?` : ""} description={approving ? `They apply from ${monthName(approving.effectiveFrom)}, the next time that month is calculated. Approving records that you have checked the figures against: ${approving.source}` : undefined} confirmLabel="Approve" pending={decide.isPending} onConfirm={() => decide.mutate({ id: approving!.id, decision: "APPROVE" }, { onSuccess: () => setApproving(null) })} />
      <ReasonDialog open={!!rejecting} onClose={() => setRejecting(null)} title={rejecting ? `Reject the proposed rules for ${stateName(rejecting.state)}?` : ""} description="Nothing changes. Payroll is told why." label="What is wrong with it" confirmLabel="Reject" destructive pending={decide.isPending} onConfirm={(note) => decide.mutate({ id: rejecting!.id, decision: "REJECT", note }, { onSuccess: () => setRejecting(null) })} />
      <ReasonDialog open={!!confirming} onClose={() => setConfirming(null)} title={confirming ? `Confirm the rules for ${stateName(confirming.state)}?` : ""} description={`This records that the figures have been checked and still hold for ${data.financialYear}. It does not change them.`} label="Who checked them, or against what" hint="For example: checked with our payroll consultant against the state notification." confirmLabel="Confirm" pending={confirm.isPending} onConfirm={(note) => confirm.mutate({ id: confirming!.id, note }, { onSuccess: () => setConfirming(null) })} />
    </div>
  );
}

const BLANK: StateRules = { pt: { enabled: true, frequency: "MONTHLY", slabs: [{ upTo: 15000, amount: 0, monthAmounts: [] }, { upTo: null, amount: 200, monthAmounts: [] }], deductIn: [9, 3] }, lwf: { enabled: false, employee: 0, employer: 0, months: [12] } };

function MonthBoxes({ legend, value, onChange }: { legend: string; value: number[]; onChange: (v: number[]) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">{legend}</legend>
      <div className="grid grid-cols-4 gap-x-3 gap-y-1.5 sm:grid-cols-6">
        {MONTHS.map((m, i) => (
          <label key={m} className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={value.includes(i + 1)} onChange={(e) => onChange(e.target.checked ? [...value, i + 1] : value.filter((x) => x !== i + 1))} />{m}</label>
        ))}
      </div>
    </fieldset>
  );
}

function RuleDialog({ target, data, onClose }: { target: { state: StateView | null } | null; data: StatesData; onClose: () => void }) {
  const [shown, setShown] = useState<typeof target>(null);
  const [code, setCode] = useState("");
  const [from, setFrom] = useState(data.currentMonth);
  const [rules, setRules] = useState<StateRules>(BLANK);
  const [source, setSource] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (target !== shown) {
    setShown(target);
    if (target) {
      setCode(target.state?.code ?? "");
      setFrom(data.currentMonth);
      setRules(target.state?.inForce?.data ?? BLANK);
      setSource("");
      setErrors({});
    }
  }
  const save = usePayrollAction(() => api("/payroll/states/rules", { method: "POST", body: { state: code, effectiveFrom: from, data: rules, source } }), "Proposed. An administrator has been asked to approve it.");
  const pt = (patch: Partial<StateRules["pt"]>) => { setRules((r) => ({ ...r, pt: { ...r.pt, ...patch } })); setErrors({}); };
  const lwf = (patch: Partial<StateRules["lwf"]>) => { setRules((r) => ({ ...r, lwf: { ...r.lwf, ...patch } })); setErrors({}); };
  const slab = (i: number, patch: Partial<Slab>) => pt({ slabs: rules.pt.slabs.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const taken = new Set(data.states.map((s) => s.code));
  const problem = errors.slabs ?? errors.deductIn ?? errors.months ?? Object.entries(errors).find(([k]) => !["state", "effectiveFrom", "source"].includes(k))?.[1];
  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); if (!code) return setErrors({ state: "Choose a state." }); save.mutate(undefined, { onSuccess: onClose, onError: (err) => setErrors({ ...fieldsOf(err), ...(Object.keys(fieldsOf(err)).length ? {} : { form: errorMessage(err) }) }) }); }}>
          <DialogHeader>
            <DialogTitle>{shown?.state ? `Propose new rules for ${shown.state.name}` : "Add rules for a state"}</DialogTitle>
            <DialogDescription>Nothing changes until an administrator other than you approves it. Months already paid are never recalculated.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {shown?.state ? null : (
              <Field label="State" required error={errors.state}>
                <NativeSelect value={code} onChange={(e) => { setCode(e.target.value); setErrors({}); }}>
                  <option value="">Choose…</option>
                  {data.allStates.filter((s) => !taken.has(s.code)).map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
                </NativeSelect>
              </Field>
            )}
            <Field label="Applies from" required error={errors.effectiveFrom} hint="The first payroll month calculated with these rules."><Input type="month" className="h-10" value={from} onChange={(e) => { setFrom(e.target.value); setErrors({}); }} /></Field>
          </div>

          <section className="grid gap-3">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold">Professional tax</h3>
              <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={rules.pt.enabled} onChange={(e) => pt({ enabled: e.target.checked })} />Deducted in this state</label>
            </div>
            {rules.pt.enabled ? (
              <>
                <Field label="How it is charged">
                  <NativeSelect value={rules.pt.frequency} onChange={(e) => pt({ frequency: e.target.value as "MONTHLY" | "HALF_YEARLY" })}>
                    <option value="MONTHLY">Every month, by that month&apos;s pay</option>
                    <option value="HALF_YEARLY">Half-yearly, by six months&apos; pay (April to September, October to March)</option>
                  </NativeSelect>
                </Field>
                {rules.pt.frequency === "HALF_YEARLY" ? <MonthBoxes legend="Deducted in" value={rules.pt.deductIn} onChange={(v) => pt({ deductIn: v })} /> : null}
                <ul className="flex flex-col gap-3">
                  {rules.pt.slabs.map((s, i) => (
                    <li key={i} className="grid grid-cols-2 items-end gap-3 sm:grid-cols-[1fr_1fr_1fr_1fr_auto]">
                      <Field label={rules.pt.frequency === "MONTHLY" ? "Monthly pay up to, ₹" : "Half-year pay up to, ₹"}>{s.upTo === null ? <Input className="h-10" disabled value="Above that" /> : <Input className="h-10" type="number" min={0} step={1} value={s.upTo} onChange={(e) => slab(i, { upTo: Number(e.target.value) })} />}</Field>
                      <Field label={rules.pt.frequency === "MONTHLY" ? "Tax a month, ₹" : "Tax a half-year, ₹"}><Input className="h-10" type="number" min={0} step={1} value={s.amount} onChange={(e) => slab(i, { amount: Number(e.target.value) })} /></Field>
                      <Field label="Different in">
                        <NativeSelect disabled={rules.pt.frequency !== "MONTHLY"} value={s.monthAmounts[0]?.month ?? ""} onChange={(e) => slab(i, { monthAmounts: e.target.value ? [{ month: Number(e.target.value), amount: s.monthAmounts[0]?.amount ?? s.amount }] : [] })}>
                          <option value="">No month</option>
                          {MONTHS.map((m, j) => <option key={m} value={j + 1}>{m}</option>)}
                        </NativeSelect>
                      </Field>
                      <Field label="That month, ₹"><Input className="h-10" type="number" min={0} step={1} disabled={!s.monthAmounts.length} value={s.monthAmounts[0]?.amount ?? ""} onChange={(e) => slab(i, { monthAmounts: [{ month: s.monthAmounts[0]!.month, amount: Number(e.target.value) }] })} /></Field>
                      <Button type="button" size="icon" variant="ghost" className="mb-0.5" aria-label={`Remove slab ${i + 1}`} disabled={s.upTo === null || rules.pt.slabs.length <= 1} onClick={() => pt({ slabs: rules.pt.slabs.filter((_, j) => j !== i) })}><Trash2 aria-hidden /></Button>
                    </li>
                  ))}
                </ul>
                <div><Button type="button" size="sm" variant="outline" disabled={rules.pt.slabs.length >= 12} onClick={() => { const fixed = rules.pt.slabs.slice(0, -1); const last = fixed.at(-1)?.upTo ?? 0; pt({ slabs: [...fixed, { upTo: last + 10000, amount: 0, monthAmounts: [] }, rules.pt.slabs.at(-1)!] }); }}><Plus aria-hidden />Add a slab</Button></div>
              </>
            ) : null}
          </section>

          <section className="grid gap-3">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold">Labour welfare fund</h3>
              <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={rules.lwf.enabled} onChange={(e) => lwf({ enabled: e.target.checked })} />Deducted in this state</label>
            </div>
            {rules.lwf.enabled ? (
              <>
                <div className="grid grid-cols-2 gap-4">
                  <Field label="Employee, ₹"><Input className="h-10" type="number" min={0} step={1} value={rules.lwf.employee} onChange={(e) => lwf({ employee: Number(e.target.value) })} /></Field>
                  <Field label="Employer, ₹"><Input className="h-10" type="number" min={0} step={1} value={rules.lwf.employer} onChange={(e) => lwf({ employer: Number(e.target.value) })} /></Field>
                </div>
                <MonthBoxes legend="Deducted in" value={rules.lwf.months} onChange={(v) => lwf({ months: v })} />
              </>
            ) : null}
          </section>

          <Field label="Where these figures come from" required error={errors.source} hint="The notification, circular or adviser. The approver checks the figures against this."><Input className="h-10" maxLength={300} value={source} onChange={(e) => { setSource(e.target.value); setErrors({}); }} /></Field>
          {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Propose for approval</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
