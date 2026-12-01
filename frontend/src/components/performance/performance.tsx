"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ClipboardCheck, Loader2, Play, Plus, Square, Target } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ConfirmDialog } from "@/components/shared/dialogs";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { Pill } from "@/components/shared/pill";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { TAB_CLASS } from "@/components/leave/leave";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import { formatDate, timeAgo } from "@/lib/format";
import { isoDay, useLinkedTab } from "@/lib/time";
import { RATINGS, REVIEW_STATUS, useWorkAction, type Goal, type ReviewStatus } from "@/lib/workplace";
import { cn } from "@/lib/utils";

const KEYS = ["goals", "reviews", "review-cycles"];
const fieldsOf = (err: unknown) => (err instanceof ApiError ? (err.fields ?? {}) : {});

interface Reviews {
  linked: boolean;
  canManage: boolean;
  today: string;
  mine: { id: string; status: ReviewStatus; cycle: string; cycleStatus: string; selfDueDate: string; reviewer: string | null }[];
  toWrite: { id: string; status: ReviewStatus; cycle: string; managerDueDate: string; employee: { id: string; name: string; jobTitle: string } }[];
  team: { id: string; name: string; jobTitle: string; direct: boolean; goals: number; done: number; averageProgress: number | null }[];
}

export function Performance() {
  const linked = useLinkedTab();
  const [chosen, setChosen] = useState<string | null>(null);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["reviews", "mine"], queryFn: () => api<Reviews>("/reviews/mine") });
  if (isPending) return <><PageHeader title="Performance" /><Skeleton className="h-64 rounded-2xl" /></>;
  if (error) return <><PageHeader title="Performance" /><div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;
  const due = data.mine.filter((r) => r.status === "SELF_PENDING" || r.status === "SHARED").length + data.toWrite.filter((r) => r.status === "MANAGER_PENDING").length;
  const tabs = [
    { value: "goals", label: "My goals", show: data.linked },
    { value: "reviews", label: due ? `Reviews (${due})` : "Reviews", show: data.linked },
    { value: "team", label: "My team", show: data.team.length > 0 },
    { value: "cycles", label: "Review cycles", show: data.canManage },
  ].filter((t) => t.show);
  const tab = chosen ?? (tabs.some((t) => t.value === linked) ? linked! : (tabs[0]?.value ?? "goals"));
  return (
    <>
      <PageHeader title="Performance" description="Goals through the year, and a review each cycle. Reviews are visible only to you, your reviewer and People Operations." />
      {tabs.length === 0 ? <div className="panel"><EmptyState icon={Target} title="Nothing to show" description="This login is not linked to an employee record." /></div> : (
        <Tabs value={tab} onValueChange={(v) => setChosen(String(v))} className="gap-5">
          <div className="overflow-x-auto"><TabsList variant="line" className="h-10 gap-1 border-b">{tabs.map((t) => <TabsTrigger key={t.value} value={t.value} className={TAB_CLASS}>{t.label}</TabsTrigger>)}</TabsList></div>
          {data.linked ? <TabsContent value="goals"><Goals /></TabsContent> : null}
          {data.linked ? <TabsContent value="reviews"><ReviewLists data={data} /></TabsContent> : null}
          {data.team.length ? <TabsContent value="team"><Team team={data.team} /></TabsContent> : null}
          {data.canManage ? <TabsContent value="cycles"><Cycles today={data.today} /></TabsContent> : null}
        </Tabs>
      )}
    </>
  );
}

// ── Goals ──

export function ProgressBar({ value, label }: { value: number; label: string }) {
  return <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} className="h-1.5 overflow-hidden rounded-full bg-muted"><div className={cn("h-full rounded-full", value === 100 ? "bg-status-ready" : "bg-primary")} style={{ width: `${value}%` }} /></div>;
}

export function Goals({ employeeId, name }: { employeeId?: string; name?: string }) {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["goals", employeeId ?? "me"], queryFn: () => api<{ items: Goal[] }>("/goals", { query: { employeeId } }) });
  const [editing, setEditing] = useState<Goal | "new" | null>(null);
  const [updating, setUpdating] = useState<Goal | null>(null);
  if (isPending) return <Skeleton className="h-40 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const whose = name ? `${name}'s` : "your";
  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end"><Button variant={employeeId ? "outline" : "default"} onClick={() => setEditing("new")}><Plus aria-hidden />{name ? `Set a goal for ${name.split(" ")[0]}` : "Add a goal"}</Button></div>
      {data.items.length === 0 ? <div className="panel"><EmptyState compact icon={Target} title="No goals yet" description={`Goals give ${whose} review something concrete to look back on.`} /></div> : (
        <ul className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {data.items.map((g) => (
            <li key={g.id} className={cn("panel flex flex-col gap-3 p-5", g.status === "DROPPED" && "opacity-70")}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{g.title}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{g.dueDate ? `Due ${formatDate(g.dueDate)}` : "No due date"}</p>
                </div>
                <Pill tone={g.status === "DONE" ? "ready" : g.status === "DROPPED" ? "muted" : "progress"}>{g.status === "DONE" ? "Done" : g.status === "DROPPED" ? "Dropped" : `${g.progress}%`}</Pill>
              </div>
              {g.description ? <p className="text-sm text-muted-foreground">{g.description}</p> : null}
              <ProgressBar value={g.progress} label={`Progress on ${g.title}`} />
              {g.updates[0] ? <p className="text-xs text-muted-foreground">{g.updates[0].note ? `“${g.updates[0].note}” · ` : ""}{g.updates[0].by ?? "Someone"}, {timeAgo(g.updates[0].createdAt)}</p> : <p className="text-xs text-muted-foreground">No check-ins yet.</p>}
              <div className="mt-auto flex gap-2">
                {g.status !== "DROPPED" ? <Button size="sm" variant="outline" onClick={() => setUpdating(g)}>Update progress</Button> : null}
                <Button size="sm" variant="ghost" onClick={() => setEditing(g)}>Edit</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <GoalDialog value={editing} onClose={() => setEditing(null)} employeeId={employeeId} />
      <ProgressDialog goal={updating} onClose={() => setUpdating(null)} />
    </div>
  );
}

function GoalDialog({ value, onClose, employeeId }: { value: Goal | "new" | null; onClose: () => void; employeeId?: string }) {
  const existing = value && value !== "new" ? value : null;
  const [form, setForm] = useState({ title: "", description: "", dueDate: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<typeof value>(null);
  if (value !== shown) { setShown(value); if (value) { setForm({ title: existing?.title ?? "", description: existing?.description ?? "", dueDate: existing?.dueDate ? isoDay(existing.dueDate) : "" }); setErrors({}); } }
  const save = useWorkAction(KEYS, () => api(existing ? `/goals/${existing.id}` : "/goals", { method: existing ? "PUT" : "POST", body: { ...form, employeeId } }), existing ? "Goal updated." : "Goal added.");
  const remove = useWorkAction(KEYS, () => api(`/goals/${existing!.id}`, { method: "DELETE" }), "Goal deleted.");
  const set = (patch: Partial<typeof form>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  return (
    <Dialog open={!!value} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass sm:max-w-md">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: onClose, onError: (err) => setErrors(fieldsOf(err)) }); }}>
          <DialogHeader><DialogTitle>{existing ? "Edit goal" : "New goal"}</DialogTitle><DialogDescription>Say what will be true when it is done, so progress can be judged.</DialogDescription></DialogHeader>
          <Field label="Goal" required error={errors.title}><Input className="h-10" maxLength={140} value={form.title} onChange={(e) => set({ title: e.target.value })} /></Field>
          <Field label="Details" error={errors.description}><Textarea rows={3} maxLength={1000} value={form.description} onChange={(e) => set({ description: e.target.value })} /></Field>
          <Field label="Due" error={errors.dueDate}><Input type="date" className="h-10" value={form.dueDate} onChange={(e) => set({ dueDate: e.target.value })} /></Field>
          <DialogFooter>
            {existing && existing.updates.length === 0 ? <Button type="button" variant="ghost" className="sm:mr-auto" disabled={remove.isPending} onClick={() => remove.mutate(undefined, { onSuccess: onClose })}>Delete</Button> : null}
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ProgressDialog({ goal, onClose }: { goal: Goal | null; onClose: () => void }) {
  const [progress, setProgress] = useState(0);
  const [note, setNote] = useState("");
  const [shown, setShown] = useState<Goal | null>(null);
  if (goal !== shown) { setShown(goal); if (goal) { setProgress(goal.progress); setNote(""); } }
  const save = useWorkAction(KEYS, (status?: "DROPPED") => api(`/goals/${goal!.id}/progress`, { method: "POST", body: { progress, note, status } }), "Progress recorded.");
  return (
    <Dialog open={!!goal} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass sm:max-w-md">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: onClose }); }}>
          <DialogHeader><DialogTitle>Update progress</DialogTitle><DialogDescription>{shown?.title}</DialogDescription></DialogHeader>
          <Field label={`Progress: ${progress}%`} hint={progress === 100 ? "This marks the goal as done." : undefined}>
            <input type="range" min={0} max={100} step={5} className="h-10 w-full accent-primary" value={progress} onChange={(e) => setProgress(Number(e.target.value))} />
          </Field>
          <Field label="What changed" hint="Optional, but it is what you will read at review time."><Textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <DialogFooter>
            <Button type="button" variant="ghost" className="sm:mr-auto" disabled={save.isPending} onClick={() => save.mutate("DROPPED", { onSuccess: onClose })}>Drop this goal</Button>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Record</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Reviews ──

function ReviewLists({ data }: { data: Reviews }) {
  const row = (href: string, title: string, sub: string, status: ReviewStatus, action: string | null) => (
    <li key={href}>
      <Link href={href} className="flex items-center gap-4 px-5 py-3.5 transition-colors duration-150 hover:bg-accent/60">
        <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{title}</span><span className="block text-xs text-muted-foreground">{sub}</span></span>
        {action ? <Pill tone="risk">{action}</Pill> : <Pill tone={REVIEW_STATUS[status].tone}>{REVIEW_STATUS[status].label}</Pill>}
        <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
      </Link>
    </li>
  );
  return (
    <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-2">
      <Panel title="My reviews" bodyClassName="px-0 pb-0">
        {data.mine.length ? <ul className="divide-y">{data.mine.map((r) => row(`/performance/reviews/${r.id}`, r.cycle, r.reviewer ? `Reviewed by ${r.reviewer}` : "No reviewer assigned yet", r.status, r.cycleStatus === "ACTIVE" && r.status === "SELF_PENDING" ? `Write by ${formatDate(r.selfDueDate)}` : r.status === "SHARED" ? "Read and acknowledge" : null))}</ul> : <p className="px-5 pb-5 text-sm text-muted-foreground">You have no reviews yet. One appears when a review cycle starts.</p>}
      </Panel>
      <Panel title="Reviews to write" description="For the people you review" bodyClassName="px-0 pb-0">
        {data.toWrite.length ? <ul className="divide-y">{data.toWrite.map((r) => row(`/performance/reviews/${r.id}`, r.employee.name, `${r.employee.jobTitle} · ${r.cycle}`, r.status, r.status === "MANAGER_PENDING" ? `Write by ${formatDate(r.managerDueDate)}` : null))}</ul> : <p className="px-5 pb-5 text-sm text-muted-foreground">Nobody is waiting for a review from you.</p>}
      </Panel>
    </div>
  );
}

function Team({ team }: { team: Reviews["team"] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <ul className="flex flex-col gap-3">
      {team.map((p) => (
        <li key={p.id} className="panel">
          <button type="button" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)} className="flex w-full items-center gap-4 px-5 py-3.5 text-left">
            <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{p.name}</span><span className="block text-xs text-muted-foreground">{p.jobTitle}{p.direct ? "" : " · reports to someone in your team"}</span></span>
            <span className="hidden w-40 sm:block">{p.averageProgress === null ? null : <ProgressBar value={p.averageProgress} label={`${p.name}'s average progress`} />}</span>
            <span className="w-28 text-right text-xs text-muted-foreground">{p.goals ? `${p.done} of ${p.goals} goals done` : "No goals"}</span>
            <ChevronDown className={cn("size-4 text-muted-foreground transition-transform duration-200", open === p.id && "rotate-180")} aria-hidden />
          </button>
          {open === p.id ? <div className="border-t p-4"><Goals employeeId={p.id} name={p.name} /></div> : null}
        </li>
      ))}
    </ul>
  );
}

// ── Review cycles (people operations) ──

interface CycleRow { id: string; name: string; periodStart: string; periodEnd: string; selfDueDate: string; managerDueDate: string; status: "DRAFT" | "ACTIVE" | "CLOSED"; counts: { total: number; selfDone: number; shared: number; acknowledged: number; noReviewer: number } }
interface CycleDetail extends CycleRow { ratings: number[]; reviews: { id: string; status: ReviewStatus; rating: number | null; employee: { id: string; name: string; jobTitle: string; department: string | null }; reviewer: { id: string; name: string } | null }[] }
const CYCLE: Record<CycleRow["status"], { label: string; tone: "muted" | "progress" | "ready" }> = { DRAFT: { label: "Not started", tone: "muted" }, ACTIVE: { label: "Running", tone: "progress" }, CLOSED: { label: "Closed", tone: "ready" } };

function Cycles({ today }: { today: string }) {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["review-cycles"], queryFn: () => api<CycleRow[]>("/review-cycles") });
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: "launch" | "close"; cycle: CycleRow } | null>(null);
  const act = useWorkAction(KEYS, (v: { id: string; kind: "launch" | "close" }) => api<CycleDetail>(`/review-cycles/${v.id}/${v.kind}`, { method: "POST" }), (c) => (c.status === "ACTIVE" ? `Started. ${c.reviews.length} people have been asked for a self-assessment.` : "Cycle closed. Reviews can no longer be changed."));
  if (isPending) return <Skeleton className="h-48 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end"><Button onClick={() => setCreating(true)}><Plus aria-hidden />New cycle</Button></div>
      {data.length === 0 ? <div className="panel"><EmptyState icon={ClipboardCheck} title="No review cycles yet" description="A cycle gives everyone a self-assessment and a review from their manager." /></div> : (
        <ul className="flex flex-col gap-3">
          {data.map((c) => (
            <li key={c.id} className="panel">
              <div className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center">
                <button type="button" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                  <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-200", open === c.id && "rotate-180")} aria-hidden />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold">{c.name}</span>
                    <span className="block text-xs text-muted-foreground">{formatDate(c.periodStart)} to {formatDate(c.periodEnd)}{c.status !== "DRAFT" ? ` · ${c.counts.selfDone} of ${c.counts.total} self-assessments in · ${c.counts.shared} shared · ${c.counts.acknowledged} acknowledged` : ` · self-assessments due ${formatDate(c.selfDueDate)}`}</span>
                  </span>
                </button>
                <Pill tone={CYCLE[c.status].tone}>{CYCLE[c.status].label}</Pill>
                {c.status === "DRAFT" ? <Button size="sm" onClick={() => setConfirm({ kind: "launch", cycle: c })}><Play aria-hidden />Start</Button> : null}
                {c.status === "ACTIVE" ? <Button size="sm" variant="outline" onClick={() => setConfirm({ kind: "close", cycle: c })}><Square aria-hidden />Close</Button> : null}
              </div>
              {open === c.id && c.status !== "DRAFT" ? <div className="border-t"><CycleReviews id={c.id} /></div> : null}
            </li>
          ))}
        </ul>
      )}
      <CycleDialog open={creating} onClose={() => setCreating(false)} today={today} />
      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm?.kind === "launch" ? `Start “${confirm.cycle.name}”?` : `Close “${confirm?.cycle.name}”?`}
        description={confirm?.kind === "launch" ? "Every current employee gets a review, written by their manager as of today, and is asked for a self-assessment." : `Nothing more can be written. ${confirm ? confirm.cycle.counts.total - confirm.cycle.counts.shared : 0} review(s) have not been shared and will stay unfinished.`}
        confirmLabel={confirm?.kind === "launch" ? "Start cycle" : "Close cycle"}
        destructive={confirm?.kind === "close"}
        pending={act.isPending}
        onConfirm={() => act.mutate({ id: confirm!.cycle.id, kind: confirm!.kind }, { onSuccess: () => setConfirm(null), onError: () => setConfirm(null) })}
      />
    </div>
  );
}

function CycleReviews({ id }: { id: string }) {
  const { data, error, isPending } = useQuery({ queryKey: ["review-cycles", id], queryFn: () => api<CycleDetail>(`/review-cycles/${id}`) });
  if (isPending) return <Skeleton className="m-4 h-32" />;
  if (error) return <p role="alert" className="p-5 text-sm text-destructive">{errorMessage(error)}</p>;
  const rated = data.ratings.reduce((n, r) => n + r, 0);
  const max = Math.max(...data.ratings, 1);
  return (
    <div className="grid grid-cols-1 gap-5 p-5 *:min-w-0 xl:grid-cols-[1fr_18rem]">
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[34rem] text-sm">
          <thead className="border-b text-xs text-muted-foreground"><tr><th scope="col" className="py-2 pr-3 text-left font-medium">Employee</th><th scope="col" className="px-3 py-2 text-left font-medium">Reviewer</th><th scope="col" className="px-3 py-2 text-left font-medium">Stage</th><th scope="col" className="py-2 pl-3 text-left font-medium">Rating</th></tr></thead>
          <tbody>
            {data.reviews.map((r) => (
              <tr key={r.id} className="border-b last:border-0">
                <th scope="row" className="py-2.5 pr-3 text-left font-normal"><Link href={`/performance/reviews/${r.id}`} className="font-medium hover:underline">{r.employee.name}</Link><span className="block text-xs text-muted-foreground">{r.employee.department ?? r.employee.jobTitle}</span></th>
                <td className="px-3 py-2.5">{r.reviewer?.name ?? <span className="text-status-risk">Nobody: assign one</span>}</td>
                <td className="px-3 py-2.5"><Pill tone={REVIEW_STATUS[r.status].tone}>{REVIEW_STATUS[r.status].label}</Pill></td>
                <td className="py-2.5 pl-3 text-muted-foreground">{r.rating ? <span className="text-foreground">{r.rating} · {RATINGS[r.rating - 1]}</span> : "Not shared yet"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div>
        <h3 className="text-xs font-semibold text-muted-foreground">Ratings shared so far</h3>
        {rated === 0 ? <p className="mt-2 text-sm text-muted-foreground">No reviews have been shared yet.</p> : (
          <ul className="mt-3 flex flex-col gap-3">
            {[5, 4, 3, 2, 1].map((n) => (
              <li key={n} title={`${RATINGS[n - 1]}: ${data.ratings[n - 1]}`}>
                <p className="text-xs">{n} · {RATINGS[n - 1]}</p>
                <div className="mt-1 flex items-center gap-2"><div className="h-2.5 rounded-r-[4px] bg-[var(--viz-1)]" style={{ width: `max(2px, ${(data.ratings[n - 1]! / max) * 80}%)` }} /><span className="text-xs font-semibold tabular-nums">{data.ratings[n - 1]}</span></div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function CycleDialog({ open, onClose, today }: { open: boolean; onClose: () => void; today: string }) {
  const plus = (days: number) => new Date(new Date(today).getTime() + days * 86_400_000).toISOString().slice(0, 10);
  const blank = { name: "", periodStart: plus(-180), periodEnd: isoDay(today), selfDueDate: plus(14), managerDueDate: plus(28) };
  const [form, setForm] = useState(blank);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) { setWasOpen(open); if (open) { setForm(blank); setErrors({}); } }
  const create = useWorkAction(KEYS, () => api("/review-cycles", { method: "POST", body: form }), "Cycle created. Start it when you are ready.");
  const set = (patch: Partial<typeof form>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !create.isPending && onClose()}>
      <DialogContent className="glass sm:max-w-md">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); create.mutate(undefined, { onSuccess: onClose, onError: (err) => setErrors(fieldsOf(err)) }); }}>
          <DialogHeader><DialogTitle>New review cycle</DialogTitle><DialogDescription>Nothing is sent to anyone until you start it.</DialogDescription></DialogHeader>
          <Field label="Name" required error={errors.name}><Input className="h-10" maxLength={80} placeholder="e.g. Annual review 2026" value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Period from" required error={errors.periodStart}><Input type="date" className="h-10" value={form.periodStart} onChange={(e) => set({ periodStart: e.target.value })} /></Field>
            <Field label="Period to" required error={errors.periodEnd}><Input type="date" className="h-10" value={form.periodEnd} onChange={(e) => set({ periodEnd: e.target.value })} /></Field>
            <Field label="Self-assessments due" required error={errors.selfDueDate}><Input type="date" className="h-10" value={form.selfDueDate} onChange={(e) => set({ selfDueDate: e.target.value })} /></Field>
            <Field label="Manager reviews due" required error={errors.managerDueDate}><Input type="date" className="h-10" value={form.managerDueDate} onChange={(e) => set({ managerDueDate: e.target.value })} /></Field>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={create.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={create.isPending}>{create.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Create</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
