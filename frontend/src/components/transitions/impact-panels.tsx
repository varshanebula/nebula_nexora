"use client";

import { ArrowRight, Check, CircleCheck, CircleHelp, Flag, KeyRound, Laptop, Loader2, PackageCheck, Plus, ShieldCheck, ShieldX, Undo2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { HandoverCard } from "@/components/responsibilities/handover";
import { ReasonDialog } from "@/components/shared/dialogs";
import { Field } from "@/components/shared/field";
import { Panel } from "@/components/shared/panel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api";
import { daysUntil, formatShortDate, relativeDay, titleCase } from "@/lib/format";
import { WORK_MODE } from "@/lib/employees";
import { caseHref, useCaseAction, type AccessGrant, type Asset, type CaseDetail } from "@/lib/transitions";
import { cn } from "@/lib/utils";

const chip = "inline-flex h-6 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap";

// ── Internal move: current state against proposed ──

export function MovePanel({ c }: { c: CaseDetail }) {
  if (!c.move) return null;
  const show = (field: string, v: string | null) => (v === null ? "Not set" : field === "Work arrangement" ? (WORK_MODE[v] ?? v) : v);
  const applied = c.status === "COMPLETED";
  return (
    <Panel title="What changes" description={applied ? "Applied to the employee's profile on completion." : "The profile changes only when this move is approved and completed."}>
      <dl className="flex flex-col">
        {c.move.map((m) => (
          <div key={m.field} className="grid grid-cols-[7.5rem_1fr] items-baseline gap-x-3 border-b py-2.5 text-sm last:border-0 sm:grid-cols-[9rem_1fr]">
            <dt className="text-xs text-muted-foreground">{m.field}</dt>
            <dd className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {m.changed ? (
                <>
                  <span className="text-muted-foreground line-through decoration-muted-foreground/50">{show(m.field, m.from)}</span>
                  <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-label="becomes" />
                  <span className="font-semibold">{show(m.field, m.to)}</span>
                </>
              ) : (
                <span className="text-muted-foreground">{show(m.field, m.from)} · no change</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

// ── What is still open ──

export function ImpactSummary({ c }: { c: CaseDetail }) {
  const i = c.impact;
  if (!i) return null;
  const leaving = c.type === "OFFBOARDING";
  const rows = [
    { label: "Responsibilities without a plan", value: i.withoutPlan, of: i.responsibilities },
    { label: "Handovers not yet validated", value: i.notValidated, of: i.responsibilities },
    { label: "Critical or high-priority still open", value: i.criticalOpen },
    { label: "Responsibilities with nothing written down", value: i.needsDocumentation },
    { label: "Access entries awaiting a decision", value: i.accessUndecided },
    { label: "Access changes not yet confirmed", value: i.accessUnconfirmed },
    ...(leaving ? [{ label: "Assets to recover", value: i.assetsOutstanding }] : []),
  ];
  const open = rows.reduce((n, r) => n + r.value, 0);
  const d = i.departure;
  return (
    <Panel title={leaving ? "Departure impact" : "Open items"} description={c.status === "COMPLETED" ? "Everything was settled before completion." : open ? "What has to be settled before this can be completed" : "Nothing outstanding in the records."}>
      <dl className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between gap-3 border-b py-2 text-sm">
            <dt className="text-muted-foreground">{r.label}</dt>
            <dd className={cn("flex items-center gap-1 font-semibold tabular-nums", r.value > 0 ? "text-status-risk" : "text-status-ready")}>
              {r.value === 0 ? <CircleCheck className="size-3.5" aria-hidden /> : null}
              {r.value}
              {r.of !== undefined && r.value > 0 ? <span className="font-normal text-muted-foreground">of {r.of}</span> : null}
            </dd>
          </div>
        ))}
      </dl>

      {d ? (
        <div className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2">
          <List title="Projects affected" empty="None linked to their responsibilities." items={d.projects.map((p) => ({ key: p, primary: p }))} />
          <List
            title="Work they still owe others"
            empty="No open tasks on other people's transitions."
            items={d.pendingWork.map((t) => ({ key: t.id, primary: t.title, href: caseHref(t.caseType, t.caseId), secondary: `For ${t.forEmployee} · due ${relativeDay(t.dueDate)}`, warn: t.isCritical || daysUntil(t.dueDate) < 0 }))}
          />
          <List title="Direct reports needing a new manager" empty="They manage nobody." items={d.directReports.map((p) => ({ key: p.id, primary: p.fullName, secondary: p.jobTitle, href: `/employees/${p.id}`, warn: true }))} />
          <List
            title="Knowledge they hold"
            empty="No knowledge items recorded."
            items={d.knowledge.map((k) => ({ key: k.id, primary: k.title, href: `/knowledge/${k.id}`, secondary: `${titleCase(k.status)}${k.status === "VERIFIED" ? "" : " · not verified"} · successor: ${k.successor ?? "none"}`, warn: k.status !== "VERIFIED" }))}
          />
          <List title="Customer and stakeholder relationships" empty="None recorded." items={d.customerRelationships.map((k) => ({ key: k.id, primary: k.title, href: `/knowledge/${k.id}`, secondary: `Successor: ${k.successor ?? "none"}`, warn: !k.successor }))} />
          <List title="Responsibilities they were due to inherit" empty="None." items={d.inheriting.map((r) => ({ key: r.id, primary: r.name, secondary: r.from ? `From ${r.from} — needs a different successor` : "Needs a different successor", warn: true }))} />
        </div>
      ) : null}

      {d?.notTracked.length ? (
        <div className="mt-5 rounded-xl border border-dashed p-3">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold">
            <CircleHelp className="size-3.5 text-muted-foreground" aria-hidden />
            Not in the records
          </h3>
          <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
            {d.notTracked.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </Panel>
  );
}

function List({ title, empty, items }: { title: string; empty: string; items: { key: string; primary: string; secondary?: string; href?: string; warn?: boolean }[] }) {
  return (
    <div className="min-w-0">
      <h3 className="text-xs font-semibold">
        {title}
        {items.length ? <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">{items.length}</span> : null}
      </h3>
      {items.length ? (
        <ul className="mt-1.5 flex flex-col gap-1.5">
          {items.map((i) => (
            <li key={i.key} className="min-w-0 text-sm">
              {i.href ? (
                <Link href={i.href} className="block truncate font-medium hover:underline">
                  {i.primary}
                </Link>
              ) : (
                <p className="truncate font-medium">{i.primary}</p>
              )}
              {i.secondary ? <p className={cn("truncate text-xs", i.warn ? "text-status-risk" : "text-muted-foreground")}>{i.secondary}</p> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">{empty}</p>
      )}
    </div>
  );
}

// ── Responsibilities on this case ──

export function ResponsibilitiesPanel({ c }: { c: CaseDetail }) {
  const leaving = c.type === "OFFBOARDING";
  const active = c.status === "ACTIVE" || c.status === "DRAFT" || c.status === "PENDING_APPROVAL";
  return (
    <Panel
      title="Responsibilities"
      description={c.responsibilities.length ? "Each one needs a plan, a handover, and validation by whoever takes it on." : undefined}
      action={
        c.responsibilities.length && active ? (
          <Button variant="ghost" size="sm" nativeButton={false} render={<Link href="/responsibilities/migration" />}>
            Migration view
          </Button>
        ) : undefined
      }
    >
      {c.responsibilities.length ? (
        <ul className="flex flex-col gap-3">
          {c.responsibilities.map((r) => (
            <HandoverCard key={r.id} r={r} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          {leaving ? "No responsibilities are recorded for this employee, so there is nothing to hand over in the system. If they do hold responsibilities, add them in the directory first." : "No responsibilities are being handed over as part of this move."}
        </p>
      )}
    </Panel>
  );
}

// ── Access review ──

const ACCESS_STATE = (g: AccessGrant) => {
  if (g.status === "REVOKED") return { label: "Revoked", className: "bg-status-ready/12 text-status-ready" };
  if (g.status === "DENIED") return { label: "Denied", className: "bg-muted text-muted-foreground" };
  if (g.decision === "RETAIN") return { label: "Retained", className: "bg-status-progress/12 text-status-progress" };
  if (g.decision === "GRANT" && g.confirmedAt) return { label: "Granted", className: "bg-status-ready/12 text-status-ready" };
  if (g.decision) return { label: `${titleCase(g.decision)} decided · not applied`, className: "bg-status-risk/12 text-status-risk" };
  return { label: g.status === "PENDING_GRANT" ? "Requested · awaiting decision" : "Awaiting decision", className: "bg-status-risk/12 text-status-risk" };
};

export function AccessPanel({ c }: { c: CaseDetail }) {
  const [reason, setReason] = useState<{ grant: AccessGrant; decision: "RETAIN" | "DENY" } | null>(null);
  const decide = useCaseAction((v: { id: string; decision: string; note?: string }) => api(`/access/${v.id}/decision`, { method: "POST", body: { decision: v.decision, note: v.note } }), "Decision recorded.");
  const confirm = useCaseAction((id: string) => api(`/access/${id}/confirm`, { method: "POST" }), "Confirmed. The record now matches.");
  if (!c.access) return null;
  const { grants } = c.access;
  const busy = (id: string) => (decide.isPending && decide.variables?.id === id) || (confirm.isPending && confirm.variables === id);
  const waitingToStart = c.status === "DRAFT" || c.status === "PENDING_APPROVAL";

  return (
    <Panel
      title="Access review"
      description="Security decides. IT makes the change in the real system, then confirms it here. NEXORA never changes access itself."
    >
      {grants.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {c.access.otherActive ? `No access changes are needed. ${c.access.otherActive} existing entr${c.access.otherActive === 1 ? "y is" : "ies are"} unaffected.` : "No access is recorded for this employee, so there is nothing to review here. Confirm with IT whether they hold access that was never recorded."}
        </p>
      ) : (
        <>
          {waitingToStart ? <p className="mb-3 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">Review starts when the transition is activated.</p> : null}
          <ul className="flex flex-col">
            {grants.map((g) => {
              const state = ACCESS_STATE(g);
              const isNew = g.status === "PENDING_GRANT" || g.decision === "GRANT" || g.status === "DENIED";
              return (
                <li key={g.id} className="flex flex-col gap-2 border-b py-3 last:border-0 sm:flex-row sm:items-center">
                  <KeyRound className="hidden size-4 shrink-0 text-muted-foreground sm:block" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">
                      {g.system}
                      {g.level ? <span className="font-normal text-muted-foreground"> · {g.level}</span> : null}
                      <span className="ml-2 text-xs font-normal text-muted-foreground">{isNew ? "new access" : "existing access"}</span>
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {g.decidedBy ? `Decided by ${g.decidedBy}` : "No decision yet"}
                      {g.confirmedBy && g.decision !== "RETAIN" ? ` · applied and confirmed by ${g.confirmedBy}` : ""}
                      {g.decisionNote ? ` · “${g.decisionNote}”` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn(chip, state.className)}>{state.label}</span>
                    {g.canDecide ? (
                      g.status === "PENDING_GRANT" ? (
                        <>
                          <Button size="sm" variant={g.decision === "GRANT" ? "secondary" : "outline"} disabled={busy(g.id)} onClick={() => decide.mutate({ id: g.id, decision: "GRANT" })}>
                            <ShieldCheck aria-hidden />
                            Grant
                          </Button>
                          <Button size="sm" variant="outline" disabled={busy(g.id)} onClick={() => setReason({ grant: g, decision: "DENY" })}>
                            <ShieldX aria-hidden />
                            Deny
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button size="sm" variant={g.decision === "REVOKE" ? "secondary" : "outline"} disabled={busy(g.id)} onClick={() => decide.mutate({ id: g.id, decision: "REVOKE" })}>
                            <ShieldX aria-hidden />
                            Revoke
                          </Button>
                          <Button size="sm" variant="outline" disabled={busy(g.id)} onClick={() => setReason({ grant: g, decision: "RETAIN" })}>
                            Retain
                          </Button>
                        </>
                      )
                    ) : null}
                    {g.canConfirm ? (
                      <Button size="sm" disabled={busy(g.id)} onClick={() => confirm.mutate(g.id)}>
                        {busy(g.id) ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
                        Confirm {g.decision === "GRANT" ? "granted" : g.decision === "REVOKE" ? "revoked" : "closed"}
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <ReasonDialog
        open={!!reason}
        onClose={() => setReason(null)}
        title={reason?.decision === "RETAIN" ? `Retain access to ${reason.grant.system}?` : `Deny access to ${reason?.grant.system}?`}
        description={reason?.decision === "RETAIN" ? "This access stays active after the transition. That is unusual, so the reason is recorded." : "The role normally includes this access, so the reason is recorded."}
        label="Reason"
        confirmLabel={reason?.decision === "RETAIN" ? "Retain" : "Deny"}
        pending={decide.isPending}
        onConfirm={(note) => reason && decide.mutate({ id: reason.grant.id, decision: reason.decision, note }, { onSuccess: () => setReason(null) })}
      />
    </Panel>
  );
}

// ── Assets ──

export function AssetsPanel({ assets, employeeId, title = "Assets", description }: { assets: { items: Asset[]; canAddAsset: boolean }; employeeId: string; title?: string; description?: string }) {
  const [writeOff, setWriteOff] = useState<Asset | null>(null);
  const [adding, setAdding] = useState(false);
  const close = useCaseAction((v: { id: string; action: "return" | "write-off"; note?: string }) => api(`/assets/${v.id}/${v.action}`, { method: "POST", body: { note: v.note } }), (v) => (v.action === "return" ? "Return verified." : "Asset written off."));
  return (
    <Panel
      title={title}
      description={description}
      action={
        assets.canAddAsset ? (
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus aria-hidden />
            Add
          </Button>
        ) : undefined
      }
    >
      {assets.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No assets are recorded as assigned to this employee.</p>
      ) : (
        <ul className="flex flex-col">
          {assets.items.map((a) => (
            <li key={a.id} className="flex flex-col gap-2 border-b py-3 last:border-0">
              <div className="flex items-start gap-2.5">
                <Laptop className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{a.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {a.category} · <span className="tabular-nums">{a.assetTag}</span>
                    {a.returnedAt ? ` · ${a.status === "RETURNED" ? "returned" : "written off"} ${formatShortDate(a.returnedAt)}${a.verifiedBy ? `, verified by ${a.verifiedBy}` : ""}` : ""}
                  </p>
                  {a.returnNote ? <p className="mt-0.5 text-xs text-muted-foreground">“{a.returnNote}”</p> : null}
                </div>
                <span className={cn(chip, a.status === "ASSIGNED" ? "bg-status-risk/12 text-status-risk" : a.status === "RETURNED" ? "bg-status-ready/12 text-status-ready" : "bg-muted text-muted-foreground")}>
                  {a.status === "ASSIGNED" ? "With employee" : a.status === "RETURNED" ? "Returned" : "Written off"}
                </span>
              </div>
              {a.canReturn ? (
                <div className="flex gap-2 pl-[1.625rem]">
                  <Button size="sm" disabled={close.isPending} onClick={() => close.mutate({ id: a.id, action: "return" })}>
                    <PackageCheck aria-hidden />
                    Verify return
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setWriteOff(a)}>
                    <Undo2 aria-hidden />
                    Write off
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <ReasonDialog open={!!writeOff} onClose={() => setWriteOff(null)} title={`Write off ${writeOff?.name}?`} description="Use this when the asset will not come back (lost, damaged beyond repair, or kept by agreement)." label="Why it is being written off" confirmLabel="Write off" destructive pending={close.isPending} onConfirm={(note) => writeOff && close.mutate({ id: writeOff.id, action: "write-off", note }, { onSuccess: () => setWriteOff(null) })} />
      <AddAssetDialog open={adding} onClose={() => setAdding(false)} employeeId={employeeId} />
    </Panel>
  );
}

function AddAssetDialog({ open, onClose, employeeId }: { open: boolean; onClose: () => void; employeeId: string }) {
  const empty = { name: "", assetTag: "", category: "" };
  const [v, setV] = useState(empty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setV(empty);
      setErrors({});
    }
  }
  const save = useCaseAction(() => api("/assets", { method: "POST", body: { ...v, employeeId } }), "Asset recorded.");
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (v.name.trim().length < 2) found.name = "Name the asset.";
    if (v.assetTag.trim().length < 2) found.assetTag = "Enter the asset tag.";
    if (v.category.trim().length < 2) found.category = "Enter a category.";
    setErrors(found);
    if (!Object.keys(found).length) save.mutate(undefined, { onSuccess: onClose, onError: (err) => err instanceof ApiError && err.fields && setErrors(err.fields) });
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Record an asset</DialogTitle>
            <DialogDescription>Something the company owns that this employee holds.</DialogDescription>
          </DialogHeader>
          <Field label="Asset" required error={errors.name}>
            <Input className="h-10" autoFocus placeholder='e.g. MacBook Pro 14"' value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Asset tag" required error={errors.assetTag}>
              <Input className="h-10" value={v.assetTag} onChange={(e) => setV({ ...v, assetTag: e.target.value })} />
            </Field>
            <Field label="Category" required error={errors.category}>
              <Input className="h-10" placeholder="Laptop" list="asset-categories" value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })} />
            </Field>
          </div>
          <datalist id="asset-categories">
            {["Laptop", "Monitor", "Phone", "Headset", "Security device", "Access card"].map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Record asset
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Critical path: what has to happen, by when ──

export function CriticalPath({ c }: { c: CaseDetail }) {
  const critical = c.tasks.filter((t) => t.isCritical && t.status !== "SKIPPED").sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  if (!c.readiness || critical.length === 0) return null;
  const today = new Date().toISOString().slice(0, 10);
  // Group by date, and slot "today" and the target date into the sequence.
  const dates = [...new Set([...critical.map((t) => t.dueDate.slice(0, 10)), today, c.targetDate.slice(0, 10)])].sort();
  return (
    <Panel title="Critical path" description="Critical tasks in date order. Anything red before today is late.">
      <ol className="relative flex flex-col gap-3 before:absolute before:top-2 before:bottom-2 before:left-[2.9375rem] before:w-px before:bg-border">
        {dates.map((d) => {
          const tasks = critical.filter((t) => t.dueDate.slice(0, 10) === d);
          const isToday = d === today;
          const isTarget = d === c.targetDate.slice(0, 10);
          return (
            <li key={d} className="relative flex gap-3">
              <time dateTime={d} className={cn("z-10 w-[5.875rem] shrink-0 rounded-md bg-card py-0.5 text-xs tabular-nums", isToday ? "font-semibold text-primary" : "text-muted-foreground")}>
                {formatShortDate(d)}
                {isToday ? " · today" : ""}
              </time>
              <div className="min-w-0 flex-1">
                {isTarget ? (
                  <p className="flex items-center gap-1.5 text-sm font-semibold">
                    <Flag className="size-3.5 text-primary" aria-hidden />
                    Target date
                  </p>
                ) : null}
                {tasks.map((t) => {
                  const done = t.status === "COMPLETED";
                  const late = !done && d < today;
                  return (
                    <p key={t.id} className={cn("flex items-start gap-1.5 text-sm", done ? "text-muted-foreground" : late || t.status === "BLOCKED" ? "font-medium text-status-blocked" : "")}>
                      <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", done ? "bg-status-ready" : late || t.status === "BLOCKED" ? "bg-status-blocked" : "bg-muted-foreground")} aria-hidden />
                      <span className="min-w-0">
                        {t.title}
                        <span className="font-normal text-muted-foreground"> · {done ? "done" : t.status === "BLOCKED" ? "blocked" : late ? "late" : (t.assignee?.name ?? "unassigned")}</span>
                      </span>
                    </p>
                  );
                })}
                {!tasks.length && !isTarget ? <p className="text-sm text-muted-foreground">Nothing critical due.</p> : null}
              </div>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}
