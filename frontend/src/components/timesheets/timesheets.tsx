"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Clock, Inbox, Loader2, LockOpen, Undo2 } from "lucide-react";
import { useState } from "react";
import { ReasonDialog } from "@/components/shared/dialogs";
import { PageHeader } from "@/components/shared/page-header";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { TAB_CLASS } from "@/components/leave/leave";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, errorMessage } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { isoDay, useLinkedParam, useLinkedTab, useTimeAction, type Person } from "@/lib/time";
import { h, weekLabel, type TimesheetStatus, type Week } from "@/lib/timesheets";
import { cn } from "@/lib/utils";
import { Utilisation } from "./utilisation";
import { SheetStatus, WeekGrid } from "./week-grid";

interface Overview {
  linked: boolean;
  today: string;
  canApprove: boolean;
  canManage: boolean;
  weeks: { weekStart: string; status: TimesheetStatus | null; totalMinutes: number; expectedMinutes: number; isCurrent: boolean }[];
}

export function Timesheets() {
  const linkedTab = useLinkedTab();
  const linkedWeek = useLinkedParam("week");
  const [chosen, setChosen] = useState<string | null>(null);
  const [pickedWeek, setPickedWeek] = useState<string>();
  const week = pickedWeek ?? linkedWeek ?? undefined;
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["timesheets", "overview"], queryFn: () => api<Overview>("/timesheets/overview") });

  if (isPending) return <><PageHeader title="Timesheets" /><Skeleton className="h-72 rounded-2xl" /></>;
  if (error) return <><PageHeader title="Timesheets" /><div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;

  const tabs = [
    { value: "mine", label: "My timesheet", show: true },
    { value: "approvals", label: "Approvals", show: data.canApprove },
    { value: "utilisation", label: "Utilisation", show: data.canApprove },
  ].filter((t) => t.show);
  const tab = chosen ?? (tabs.some((t) => t.value === linkedTab) ? linkedTab! : "mine");

  return (
    <>
      <PageHeader title="Timesheets" description="Log time against your projects each week and submit it for approval." />
      <Tabs value={tab} onValueChange={(v) => setChosen(String(v))} className="gap-5">
        {tabs.length > 1 ? (
          <div className="overflow-x-auto">
            <TabsList variant="line" className="h-10 gap-1 border-b">
              {tabs.map((t) => <TabsTrigger key={t.value} value={t.value} className={TAB_CLASS}>{t.label}</TabsTrigger>)}
            </TabsList>
          </div>
        ) : null}
        <TabsContent value="mine">
          {data.linked ? <Mine overview={data} week={week} onWeek={setPickedWeek} /> : <div className="panel"><EmptyState icon={Clock} title="This login has no timesheet" description="Timesheets belong to an employee record, and this account is not linked to one." /></div>}
        </TabsContent>
        {data.canApprove ? <TabsContent value="approvals"><Approvals canReopen={data.canManage} /></TabsContent> : null}
        {data.canApprove ? <TabsContent value="utilisation"><Utilisation today={data.today} orgWide={data.canManage} /></TabsContent> : null}
      </Tabs>
    </>
  );
}

function Mine({ overview, week, onWeek }: { overview: Overview; week?: string; onWeek: (w: string) => void }) {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["timesheets", "week", week ?? "current"], queryFn: () => api<Week>("/timesheets/week", { query: { week } }), placeholderData: keepPreviousData });
  const missing = overview.weeks.filter((w) => !w.isCurrent && w.expectedMinutes > 0 && (w.status === null || w.status === "DRAFT" || w.status === "REJECTED"));
  return (
    <div className="grid grid-cols-1 gap-5 *:min-w-0 xl:grid-cols-[1fr_17rem]">
      <div className="flex min-w-0 flex-col gap-4">
        {isPending ? <Skeleton className="h-72 rounded-2xl" /> : error ? <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div> : (
          // Keyed so the grid starts from the saved values whenever the week or its saved state changes.
          <WeekGrid key={`${data.weekStart}:${data.status}:${data.totalMinutes}:${data.entries.length}`} week={data} onWeek={onWeek} />
        )}
      </div>
      <aside className="panel h-fit" aria-label="Recent weeks">
        <h2 className="px-5 pt-5 pb-1 text-sm font-semibold">Recent weeks</h2>
        <p className="px-5 pb-3 text-xs text-muted-foreground">{missing.length ? `${missing.length} past week${missing.length === 1 ? " is" : "s are"} not submitted.` : "Every past week is submitted."}</p>
        <ul className="divide-y border-t">
          {overview.weeks.map((w) => {
            const active = data && isoDay(data.weekStart) === isoDay(w.weekStart);
            return (
              <li key={w.weekStart}>
                <button type="button" aria-current={active || undefined} onClick={() => onWeek(isoDay(w.weekStart))} className={cn("flex w-full items-center justify-between gap-3 px-5 py-2.5 text-left transition-colors duration-150 hover:bg-accent/60", active && "bg-accent/60")}>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{weekLabel(w.weekStart)}{w.isCurrent ? " · this week" : ""}</span>
                    <span className="block text-xs text-muted-foreground">{h(w.totalMinutes)} of {h(w.expectedMinutes)}</span>
                  </span>
                  {w.status ? <SheetStatus status={w.status} /> : <span className="text-xs text-muted-foreground">{w.isCurrent ? "Open" : "Nothing logged"}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </aside>
    </div>
  );
}

interface Approval {
  id: string;
  weekStart: string;
  weekEnd: string;
  status: TimesheetStatus;
  totalMinutes: number;
  billableMinutes: number;
  submittedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
  employee: Person;
  expectedMinutes: number;
  attendanceMinutes: number;
  projects: { id: string; name: string; code: string; minutes: number; billable: boolean }[];
  can: { decide: boolean; reopen: boolean };
}

function Approvals({ canReopen }: { canReopen: boolean }) {
  const [status, setStatus] = useState<TimesheetStatus>("SUBMITTED");
  const [open, setOpen] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<{ kind: "reject" | "reopen"; item: Approval } | null>(null);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["timesheets", "approvals", status], queryFn: () => api<{ items: Approval[] }>("/timesheets/approvals", { query: { status, pageSize: 50 } }), placeholderData: keepPreviousData });
  const decide = useTimeAction(
    (v: { id: string; decision: "APPROVE" | "REJECT"; note?: string }) => api<Week>(`/timesheets/${v.id}/decide`, { method: "POST", body: { decision: v.decision, note: v.note } }),
    (r) => (r.status === "APPROVED" ? `Approved. ${r.employee.name} has been told.` : `Sent back. ${r.employee.name} has been told why.`),
  );
  const reopen = useTimeAction((v: { id: string; reason: string }) => api<Week>(`/timesheets/${v.id}/reopen`, { method: "POST", body: { reason: v.reason } }), (r) => `Reopened. ${r.employee.name} can change and resubmit it.`);
  // More than 10% away from what the clock recorded is worth a second look.
  const differs = (a: Approval) => a.attendanceMinutes > 0 && Math.abs(a.totalMinutes - a.attendanceMinutes) > a.attendanceMinutes * 0.1;

  return (
    <div className="flex flex-col gap-4">
      <div className="w-full sm:w-56">
        <NativeSelect aria-label="Show" value={status} onChange={(e) => { setStatus(e.target.value as TimesheetStatus); setOpen(null); }}>
          <option value="SUBMITTED">Waiting for a decision</option>
          <option value="APPROVED">Approved</option>
          <option value="REJECTED">Sent back</option>
        </NativeSelect>
      </div>
      {isPending ? <Skeleton className="h-40 rounded-2xl" /> : error ? <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div> : data.items.length === 0 ? (
        <div className="panel"><EmptyState icon={Inbox} title={status === "SUBMITTED" ? "Nothing is waiting for you" : "Nothing here"} description={status === "SUBMITTED" ? "Timesheets your team submits appear here." : undefined} /></div>
      ) : (
        <ul className="flex flex-col gap-3">
          {data.items.map((a) => (
            <li key={a.id} className="panel">
              <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start">
                <PersonAvatar name={a.employee.name} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{a.employee.name}</p>
                  <p className="text-xs text-muted-foreground">{a.employee.jobTitle}{a.employee.department ? ` · ${a.employee.department}` : ""}{a.submittedAt ? ` · submitted ${timeAgo(a.submittedAt)}` : ""}</p>
                  <p className="mt-2.5 text-sm font-medium">{weekLabel(a.weekStart, a.weekEnd)}</p>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {h(a.totalMinutes)} logged of {h(a.expectedMinutes)} expected · {h(a.billableMinutes)} billable
                  </p>
                  <p className={cn("mt-0.5 text-xs", differs(a) ? "text-status-risk" : "text-muted-foreground")}>
                    {a.attendanceMinutes ? `Attendance recorded ${h(a.attendanceMinutes)} that week${differs(a) ? ", which differs from what is logged" : ""}.` : "No attendance was recorded that week."}
                  </p>
                  <ul className="mt-2.5 flex flex-wrap gap-1.5">
                    {a.projects.map((p) => <li key={p.id} className="rounded-full bg-muted px-2.5 py-1 text-xs"><span className="font-medium">{p.name}</span> <span className="text-muted-foreground tabular-nums">{h(p.minutes)}</span></li>)}
                  </ul>
                  {a.decisionNote ? <p className="mt-2 text-xs text-muted-foreground">{a.decidedBy}: “{a.decisionNote}”</p> : null}
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <Button variant="ghost" aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)}>
                    <ChevronDown className={cn("transition-transform duration-200", open === a.id && "rotate-180")} aria-hidden />
                    {open === a.id ? "Hide days" : "Show days"}
                  </Button>
                  {a.can.decide ? (
                    <>
                      <Button variant="outline" disabled={decide.isPending} onClick={() => setPrompt({ kind: "reject", item: a })}><Undo2 aria-hidden />Send back</Button>
                      <Button disabled={decide.isPending} onClick={() => decide.mutate({ id: a.id, decision: "APPROVE" })}>
                        {decide.isPending && decide.variables?.id === a.id ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
                        Approve
                      </Button>
                    </>
                  ) : a.can.reopen && canReopen ? (
                    <Button variant="outline" onClick={() => setPrompt({ kind: "reopen", item: a })}><LockOpen aria-hidden />Reopen</Button>
                  ) : null}
                </div>
              </div>
              {open === a.id ? <div className="border-t p-3"><SheetDays id={a.id} /></div> : null}
            </li>
          ))}
        </ul>
      )}
      <ReasonDialog
        open={prompt?.kind === "reject"}
        onClose={() => setPrompt(null)}
        title={`Send ${prompt?.item.employee.name}'s timesheet back?`}
        description={prompt ? `${weekLabel(prompt.item.weekStart, prompt.item.weekEnd)}. They can change it and submit again.` : undefined}
        label="What needs changing"
        confirmLabel="Send back"
        pending={decide.isPending}
        onConfirm={(note) => decide.mutate({ id: prompt!.item.id, decision: "REJECT", note }, { onSuccess: () => setPrompt(null) })}
      />
      <ReasonDialog
        open={prompt?.kind === "reopen"}
        onClose={() => setPrompt(null)}
        title={`Reopen ${prompt?.item.employee.name}'s approved timesheet?`}
        description="It goes back to a draft. They change it and it needs approving again."
        label="Why"
        confirmLabel="Reopen"
        pending={reopen.isPending}
        onConfirm={(reason) => reopen.mutate({ id: prompt!.item.id, reason }, { onSuccess: () => setPrompt(null) })}
      />
    </div>
  );
}

function SheetDays({ id }: { id: string }) {
  const { data, error, isPending } = useQuery({ queryKey: ["timesheets", "sheet", id], queryFn: () => api<Week>(`/timesheets/${id}`) });
  if (isPending) return <Skeleton className="h-40 rounded-xl" />;
  if (error) return <p role="alert" className="p-3 text-sm text-destructive">{errorMessage(error)}</p>;
  return <WeekGrid week={data} />;
}
