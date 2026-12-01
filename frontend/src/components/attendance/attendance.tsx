"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check, ChevronLeft, ChevronRight, Clock, Inbox, Loader2, LogIn, LogOut, PencilLine, Search, TriangleAlert, Users, X } from "lucide-react";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ReasonDialog } from "@/components/shared/dialogs";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { StatusPill, TAB_CLASS } from "@/components/leave/leave";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import { formatDate, formatWeekday } from "@/lib/format";
import { DAY_STATUS, clockTime, hours, isoDay, useLinkedTab, useTimeAction, type AttendanceDay, type Correction, type DayStatus, type Person, type RequestStatus, type WorkPolicy } from "@/lib/time";
import { cn } from "@/lib/utils";

interface Summary {
  present: number;
  halfDays: number;
  absent: number;
  onLeave: number;
  missingOut: number;
  workedMinutes: number;
  averageMinutes: number | null;
}
interface MyAttendance {
  linked: boolean;
  policy: WorkPolicy;
  today: string;
  canApprove: boolean;
  canManage: boolean;
  canClock?: boolean;
  clock?: { clockedIn: boolean; since: string | null; missingOutOn: string | null; workedMinutesToday: number; status: DayStatus | null };
  month?: string;
  days?: AttendanceDay[];
  summary?: Summary;
  corrections?: Correction[];
}

const monthTitle = (m: string) => new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
const shiftMonth = (m: string, by: number) => {
  const d = new Date(`${m}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
};

export function DayBadge({ status }: { status: DayStatus }) {
  const meta = DAY_STATUS[status];
  const Icon = meta.icon;
  return (
    <span className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap", meta.text, meta.bg)}>
      <Icon className="size-3.5" aria-hidden />
      {meta.label}
    </span>
  );
}

export function Attendance() {
  const linked = useLinkedTab();
  const [chosen, setChosen] = useState<string | null>(null);
  const [month, setMonth] = useState<string>();
  const [correcting, setCorrecting] = useState<string | null>(null);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["attendance", "me", month ?? "current"], queryFn: () => api<MyAttendance>("/attendance/me", { query: { month } }), placeholderData: keepPreviousData, refetchInterval: 60_000 });

  if (isPending) return <><PageHeader title="Attendance" /><Skeleton className="h-40 rounded-2xl" /></>;
  if (error) return <><PageHeader title="Attendance" /><div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;

  const tabs = [
    { value: "mine", label: "My attendance", show: true },
    { value: "team", label: "Team", show: data.canApprove },
    { value: "corrections", label: "Corrections", show: data.canApprove },
  ].filter((t) => t.show);
  const tab = chosen ?? (tabs.some((t) => t.value === linked) ? linked! : "mine");

  return (
    <>
      <PageHeader
        title="Attendance"
        description={`Times are shown in ${data.policy.timezone.replace(/_/g, " ")}. A full day is ${hours(data.policy.minFullDayMinutes)} or more.`}
        actions={data.linked && data.canClock ? <Button variant="outline" onClick={() => setCorrecting("")}><PencilLine aria-hidden />Request a correction</Button> : null}
      />
      <Tabs value={tab} onValueChange={(v) => setChosen(String(v))} className="gap-5">
        {tabs.length > 1 ? (
          <div className="overflow-x-auto">
            <TabsList variant="line" className="h-10 gap-1 border-b">
              {tabs.map((t) => <TabsTrigger key={t.value} value={t.value} className={TAB_CLASS}>{t.label}</TabsTrigger>)}
            </TabsList>
          </div>
        ) : null}
        <TabsContent value="mine">
          {data.linked ? <Mine data={data} onMonth={setMonth} onCorrect={setCorrecting} /> : <div className="panel"><EmptyState icon={Clock} title="This login has no attendance" description="Attendance belongs to an employee record, and this account is not linked to one." /></div>}
        </TabsContent>
        {data.canApprove ? <TabsContent value="team"><Team today={data.today} policy={data.policy} /></TabsContent> : null}
        {data.canApprove ? <TabsContent value="corrections"><Corrections /></TabsContent> : null}
      </Tabs>
      <CorrectionDialog date={correcting} today={data.today} onClose={() => setCorrecting(null)} />
    </>
  );
}

// ── My attendance ──

function Mine({ data, onMonth, onCorrect }: { data: MyAttendance; onMonth: (m: string) => void; onCorrect: (date: string) => void }) {
  const clock = data.clock!;
  const tz = data.policy.timezone;
  const punch = useTimeAction((dir: "in" | "out") => api<MyAttendance>(`/attendance/clock-${dir}`, { method: "POST" }), (r) => (r.clock?.clockedIn ? "Clocked in." : "Clocked out."));
  const cancel = useTimeAction((id: string) => api(`/attendance/corrections/${id}/cancel`, { method: "POST" }), "Correction withdrawn.");
  // Includes the open session as of the last refresh, which happens every minute.
  const workedToday = clock.workedMinutesToday;
  const s = data.summary!;
  const isCurrent = data.month === isoDay(data.today).slice(0, 7);

  return (
    <div className="flex flex-col gap-5">
      {clock.missingOutOn ? (
        <div role="alert" className="flex flex-col gap-3 rounded-2xl border border-status-blocked/30 bg-status-blocked/8 p-4 sm:flex-row sm:items-center">
          <TriangleAlert className="size-5 shrink-0 text-status-blocked" aria-hidden />
          <p className="flex-1 text-sm">Your clock-out on <strong className="font-semibold">{formatDate(clock.missingOutOn)}</strong> is missing, so that day has no hours. Request a correction with the time you left.</p>
          <Button variant="outline" onClick={() => onCorrect(isoDay(clock.missingOutOn!))}>Fix that day</Button>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-3">
        <section className="panel flex flex-col justify-between gap-5 p-5" aria-label="Today">
          <div>
            <p className="text-xs font-medium text-muted-foreground">{formatWeekday(data.today)}, {formatDate(data.today)}</p>
            <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">{hours(workedToday)}</p>
            <p className="mt-1 text-sm text-muted-foreground" aria-live="polite">
              {clock.clockedIn ? `Clocked in since ${clockTime(clock.since, tz)}` : clock.workedMinutesToday ? "Clocked out" : clock.status && clock.status !== "NOT_CLOCKED_IN" ? DAY_STATUS[clock.status].label : "Not clocked in yet"}
            </p>
          </div>
          {data.canClock ? (
            <Button size="lg" className="h-11" variant={clock.clockedIn ? "outline" : "default"} disabled={punch.isPending} onClick={() => punch.mutate(clock.clockedIn ? "out" : "in")}>
              {punch.isPending ? <Loader2 className="animate-spin" aria-hidden /> : clock.clockedIn ? <LogOut aria-hidden /> : <LogIn aria-hidden />}
              {clock.clockedIn ? "Clock out" : "Clock in"}
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">You can clock in from your joining date.</p>
          )}
        </section>
        <Panel className="lg:col-span-2" title={isCurrent ? "This month so far" : monthTitle(data.month!)}>
          <dl className="grid grid-cols-2 gap-5 sm:grid-cols-4">
            {[
              ["Days present", s.present, undefined],
              ["On leave", s.onLeave, undefined],
              ["Absent", s.absent, s.absent > 0],
              ["Average day", s.averageMinutes === null ? "—" : hours(s.averageMinutes), undefined],
            ].map(([label, value, warn]) => (
              <div key={String(label)}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className={cn("mt-0.5 text-2xl font-semibold tracking-tight tabular-nums", warn && "text-status-blocked")}>{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 text-xs text-muted-foreground">
            {hours(s.workedMinutes)} worked in total{s.halfDays ? ` · ${s.halfDays} half day${s.halfDays === 1 ? "" : "s"}` : ""}{s.missingOut ? ` · ${s.missingOut} day${s.missingOut === 1 ? "" : "s"} with a missing clock-out` : ""}
          </p>
        </Panel>
      </div>

      <Panel
        title={monthTitle(data.month!)}
        bodyClassName="px-0 pb-0"
        action={
          <div className="flex gap-1">
            <Button size="icon-sm" variant="ghost" aria-label="Previous month" onClick={() => onMonth(shiftMonth(data.month!, -1))}><ChevronLeft aria-hidden /></Button>
            <Button size="icon-sm" variant="ghost" aria-label="Next month" disabled={isCurrent} onClick={() => onMonth(shiftMonth(data.month!, 1))}><ChevronRight aria-hidden /></Button>
          </div>
        }
      >
        <MonthTable days={data.days!} today={data.today} timezone={tz} onCorrect={data.canClock ? onCorrect : undefined} />
      </Panel>

      {data.corrections!.length ? (
        <Panel title="My correction requests" bodyClassName="px-0 pb-0">
          <ul className="divide-y">
            {data.corrections!.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{formatWeekday(c.date)}, {formatDate(c.date)} · {c.clockIn} to {c.clockOut}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{c.reason}</p>
                  {c.decisionNote ? <p className="mt-1 text-xs text-muted-foreground">{c.decidedBy}: “{c.decisionNote}”</p> : null}
                </div>
                <StatusPill status={c.status} />
                {c.can.cancel ? <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(c.id)}>Withdraw</Button> : null}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}

/** One row per day. A table, because people read this for exact times. */
export function MonthTable({ days, today, timezone, onCorrect }: { days: AttendanceDay[]; today: string; timezone: string; onCorrect?: (date: string) => void }) {
  const shown = days.filter((d) => d.status !== "NOT_EMPLOYED" && isoDay(d.date) <= isoDay(today)).reverse();
  if (!shown.length) return <p className="px-5 pb-5 text-sm text-muted-foreground">Nothing is recorded for this month.</p>;
  const fixable = (d: AttendanceDay) => onCorrect && ["ABSENT", "HALF_DAY", "MISSING_OUT"].includes(d.status) && isoDay(d.date) < isoDay(today);
  return (
    // "relative" keeps the visually hidden column label inside the scroll area instead of widening the page.
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[34rem] text-sm">
        <thead className="border-y text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="py-2 pr-3 pl-5 text-left font-medium">Date</th>
            <th scope="col" className="px-3 py-2 text-left font-medium">Status</th>
            <th scope="col" className="px-3 py-2 text-left font-medium">In</th>
            <th scope="col" className="px-3 py-2 text-left font-medium">Out</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">Hours</th>
            <th scope="col" className="py-2 pr-5 pl-3"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {shown.map((d) => {
            const quiet = d.status === "WEEKEND" || d.status === "HOLIDAY";
            return (
              <tr key={d.date} className={cn("border-b last:border-0", quiet && "text-muted-foreground")}>
                <th scope="row" className="py-2.5 pr-3 pl-5 text-left font-normal whitespace-nowrap">
                  <span className="inline-block w-9 text-muted-foreground">{formatWeekday(d.date)}</span>
                  {formatDate(d.date)}
                </th>
                <td className="px-3 py-2.5">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <DayBadge status={d.status} />
                    {d.note ? <span className="text-xs text-muted-foreground">{d.note}</span> : null}
                    {d.regularised ? <span className="text-xs text-muted-foreground">Corrected</span> : null}
                  </span>
                </td>
                <td className="px-3 py-2.5 tabular-nums">{clockTime(d.firstIn, timezone)}</td>
                <td className="px-3 py-2.5 tabular-nums">{clockTime(d.lastOut, timezone)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{d.workedMinutes ? hours(d.workedMinutes) : "—"}</td>
                <td className="py-1.5 pr-5 pl-3 text-right">{fixable(d) ? <Button size="sm" variant="ghost" onClick={() => onCorrect!(isoDay(d.date))}>Correct</Button> : null}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function CorrectionDialog({ date, today, onClose }: { date: string | null; today: string; onClose: () => void }) {
  const [form, setForm] = useState({ date: "", clockIn: "09:30", clockOut: "18:30", reason: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<string | null>(null);
  if (date !== shown) {
    setShown(date);
    if (date !== null) { setForm({ date, clockIn: "09:30", clockOut: "18:30", reason: "" }); setErrors({}); }
  }
  const submit = useTimeAction(() => api("/attendance/corrections", { method: "POST", body: form }), "Correction requested. Your approver has been notified.");
  const set = (patch: Partial<typeof form>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  return (
    <Dialog open={date !== null} onOpenChange={(o) => !o && !submit.isPending && onClose()}>
      <DialogContent className="glass sm:max-w-md">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!form.date) return setErrors({ date: "Choose the date." });
            if (form.reason.trim().length < 5) return setErrors({ reason: "Say what happened." });
            submit.mutate(undefined, { onSuccess: onClose, onError: (err) => err instanceof ApiError && err.fields && setErrors(err.fields) });
          }}
        >
          <DialogHeader>
            <DialogTitle>Request an attendance correction</DialogTitle>
            <DialogDescription>Give the times you actually worked. Your manager approves it, and the day is marked as corrected.</DialogDescription>
          </DialogHeader>
          <Field label="Date" required error={errors.date}><Input type="date" className="h-10" max={isoDay(today)} value={form.date} onChange={(e) => set({ date: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Clocked in" required error={errors.clockIn}><Input type="time" className="h-10" value={form.clockIn} onChange={(e) => set({ clockIn: e.target.value })} /></Field>
            <Field label="Clocked out" required error={errors.clockOut}><Input type="time" className="h-10" value={form.clockOut} onChange={(e) => set({ clockOut: e.target.value })} /></Field>
          </div>
          <Field label="What happened" required error={errors.reason}><Textarea rows={2} maxLength={300} value={form.reason} onChange={(e) => set({ reason: e.target.value })} /></Field>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={submit.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={submit.isPending}>{submit.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Send request</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Team ──

interface TeamDay {
  date: string;
  isToday: boolean;
  total: number;
  counts: { in: number; notIn: number; onLeave: number; missingOut: number; off: number };
  items: (AttendanceDay & { employee: Person & { location: string } })[];
}

function Team({ today, policy }: { today: string; policy: WorkPolicy }) {
  const [date, setDate] = useState(isoDay(today));
  const [q, setQ] = useState("");
  const { data, error, isPending, isPlaceholderData, refetch } = useQuery({ queryKey: ["attendance", "team", date, q], queryFn: () => api<TeamDay>("/attendance/team", { query: { date, q, pageSize: 100 } }), placeholderData: keepPreviousData, refetchInterval: 60_000 });
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[11rem_16rem]">
        <Input type="date" aria-label="Date" className="h-10" max={isoDay(today)} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input aria-label="Search by name" placeholder="Search by name" className="h-10 pl-9" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      {isPending ? <Skeleton className="h-48 rounded-2xl" /> : error ? <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div> : (
        <div className={cn("flex flex-col gap-4 transition-opacity duration-150", isPlaceholderData && "opacity-60")}>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              [data.isToday ? "In today" : "Present", data.counts.in, false],
              [data.isToday ? "Not in yet" : "Absent", data.counts.notIn, !data.isToday && data.counts.notIn > 0],
              ["On leave", data.counts.onLeave, false],
              ["Clock-out missing", data.counts.missingOut, data.counts.missingOut > 0],
            ].map(([label, value, warn]) => (
              <li key={String(label)} className="panel px-4 py-3">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className={cn("mt-0.5 text-2xl font-semibold tabular-nums", warn && "text-status-blocked")}>{value}</p>
              </li>
            ))}
          </ul>
          {data.items.length ? (
            <div className="panel overflow-x-auto">
              <table className="w-full min-w-[36rem] text-sm">
                <thead className="border-b text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" className="py-2.5 pr-3 pl-5 text-left font-medium">Employee</th>
                    <th scope="col" className="px-3 py-2.5 text-left font-medium">Status</th>
                    <th scope="col" className="px-3 py-2.5 text-left font-medium">In</th>
                    <th scope="col" className="px-3 py-2.5 text-left font-medium">Out</th>
                    <th scope="col" className="py-2.5 pr-5 pl-3 text-right font-medium">Hours</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((r) => (
                    <tr key={r.employee.id} className="border-b last:border-0">
                      <th scope="row" className="py-2.5 pr-3 pl-5 text-left font-normal">
                        <span className="flex items-center gap-3">
                          <PersonAvatar name={r.employee.name} size="sm" />
                          <span className="min-w-0">
                            <span className="block truncate font-medium">{r.employee.name}</span>
                            <span className="block truncate text-xs text-muted-foreground">{r.employee.department ?? r.employee.jobTitle} · {r.employee.location}</span>
                          </span>
                        </span>
                      </th>
                      <td className="px-3 py-2.5"><span className="flex flex-wrap items-center gap-2"><DayBadge status={r.status} />{r.note ? <span className="text-xs text-muted-foreground">{r.note}</span> : null}</span></td>
                      <td className="px-3 py-2.5 tabular-nums">{clockTime(r.firstIn, policy.timezone)}</td>
                      <td className="px-3 py-2.5 tabular-nums">{clockTime(r.lastOut, policy.timezone)}</td>
                      <td className="py-2.5 pr-5 pl-3 text-right tabular-nums">{r.workedMinutes ? hours(r.workedMinutes) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="panel"><EmptyState compact icon={Users} title={q ? `Nobody matches “${q}”` : "Nobody to show"} /></div>
          )}
          {data.total > data.items.length ? <p className="text-xs text-muted-foreground">Showing {data.items.length} of {data.total}. Search by name to narrow the list.</p> : null}
        </div>
      )}
    </div>
  );
}

// ── Corrections to decide ──

function Corrections() {
  const [status, setStatus] = useState<RequestStatus>("PENDING");
  const [rejecting, setRejecting] = useState<Correction | null>(null);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["attendance", "corrections", status], queryFn: () => api<{ items: Correction[] }>("/attendance/corrections", { query: { status, pageSize: 50 } }), placeholderData: keepPreviousData });
  const decide = useTimeAction(
    (v: { id: string; decision: "APPROVE" | "REJECT"; note?: string }) => api<Correction>(`/attendance/corrections/${v.id}/decide`, { method: "POST", body: { decision: v.decision, note: v.note } }),
    (r) => (r.status === "APPROVED" ? `Approved. ${r.employee.name}'s day is updated.` : `Not approved. ${r.employee.name} has been told why.`),
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="w-full sm:w-56">
        <NativeSelect aria-label="Show" value={status} onChange={(e) => setStatus(e.target.value as RequestStatus)}>
          <option value="PENDING">Waiting for a decision</option>
          <option value="APPROVED">Approved</option>
          <option value="REJECTED">Not approved</option>
        </NativeSelect>
      </div>
      {isPending ? <Skeleton className="h-40 rounded-2xl" /> : error ? <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div> : data.items.length === 0 ? (
        <div className="panel"><EmptyState icon={Inbox} title={status === "PENDING" ? "Nothing is waiting for you" : "Nothing here"} description={status === "PENDING" ? "Attendance corrections from your team appear here." : undefined} /></div>
      ) : (
        <ul className="flex flex-col gap-3">
          {data.items.map((c) => (
            <li key={c.id} className="panel flex flex-col gap-4 p-5 sm:flex-row sm:items-start">
              <PersonAvatar name={c.employee.name} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{c.employee.name}</p>
                <p className="text-xs text-muted-foreground">{c.employee.jobTitle}{c.employee.department ? ` · ${c.employee.department}` : ""}</p>
                <p className="mt-2.5 text-sm font-medium">{formatWeekday(c.date)}, {formatDate(c.date)}</p>
                <dl className="mt-1.5 grid max-w-md grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">Recorded</dt>
                  <dd className="tabular-nums">{c.recorded ? `${c.recorded.clockIn ?? "—"} to ${c.recorded.clockOut ?? "no clock-out"} · ${hours(c.recorded.minutes)}` : "Nothing"}</dd>
                  <dt className="text-muted-foreground">Requested</dt>
                  <dd className="font-medium tabular-nums">{c.clockIn} to {c.clockOut} · {hours(c.minutes)}</dd>
                </dl>
                <p className="mt-2 text-sm">“{c.reason}”</p>
                {c.decisionNote ? <p className="mt-2 text-xs text-muted-foreground">{c.decidedBy}: “{c.decisionNote}”</p> : null}
              </div>
              {c.can.decide ? (
                <div className="flex shrink-0 gap-2">
                  <Button variant="outline" disabled={decide.isPending} onClick={() => setRejecting(c)}><X aria-hidden />Decline</Button>
                  <Button disabled={decide.isPending} onClick={() => decide.mutate({ id: c.id, decision: "APPROVE" })}>
                    {decide.isPending && decide.variables?.id === c.id ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
                    Approve
                  </Button>
                </div>
              ) : (
                <StatusPill status={c.status} />
              )}
            </li>
          ))}
        </ul>
      )}
      <ReasonDialog
        open={!!rejecting}
        onClose={() => setRejecting(null)}
        title={`Decline ${rejecting?.employee.name}'s correction?`}
        description={rejecting ? `${formatDate(rejecting.date)}, ${rejecting.clockIn} to ${rejecting.clockOut}.` : undefined}
        label="Why"
        hint="They see this."
        confirmLabel="Decline correction"
        destructive
        pending={decide.isPending}
        onConfirm={(note) => decide.mutate({ id: rejecting!.id, decision: "REJECT", note }, { onSuccess: () => setRejecting(null) })}
      />
    </div>
  );
}
