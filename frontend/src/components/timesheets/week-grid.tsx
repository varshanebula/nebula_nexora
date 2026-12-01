"use client";

import { ChevronLeft, ChevronRight, Loader2, Send, Undo2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError, api } from "@/lib/api";
import { formatWeekday } from "@/lib/format";
import { hours, isoDay, useTimeAction } from "@/lib/time";
import { TIMESHEET_STATUS, h, hoursText, parseHours, weekLabel, type TimesheetStatus, type Week } from "@/lib/timesheets";
import { cn } from "@/lib/utils";

export function SheetStatus({ status }: { status: TimesheetStatus }) {
  const meta = TIMESHEET_STATUS[status];
  return <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap", meta.className)}>{meta.label}</span>;
}

const dayNumber = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const key = (projectId: string, date: string) => `${projectId}:${isoDay(date)}`;
const shift = (weekStart: string, weeks: number) => new Date(new Date(weekStart).getTime() + weeks * 7 * 86_400_000).toISOString().slice(0, 10);

/**
 * One week of time, as a grid of projects by days. Used to fill in your own week
 * and, read-only, to review someone else's.
 */
export function WeekGrid({ week, onWeek }: { week: Week; onWeek?: (weekStart: string) => void }) {
  const editable = week.can.edit;
  const initial = Object.fromEntries(week.entries.map((e) => [key(e.projectId, e.date), hoursText(e.minutes)]));
  const [cells, setCells] = useState<Record<string, string>>(initial);
  const [problem, setProblem] = useState<string>();
  const notes = new Map(week.entries.map((e) => [key(e.projectId, e.date), e.note]));

  const minutesAt = (k: string) => parseHours(cells[k] ?? "");
  const invalid = Object.entries(cells).filter(([, v]) => parseHours(v) === null).map(([k]) => k);
  const dirty = week.projects.some((p) => week.days.some((d) => (minutesAt(key(p.id, d.date)) ?? -1) !== (parseHours(initial[key(p.id, d.date)] ?? "") ?? 0)));
  const dayTotal = (date: string) => week.projects.reduce((n, p) => n + (minutesAt(key(p.id, date)) ?? 0), 0);
  const rowTotal = (projectId: string) => week.days.reduce((n, d) => n + (minutesAt(key(projectId, d.date)) ?? 0), 0);
  const total = week.days.reduce((n, d) => n + dayTotal(d.date), 0);
  const body = () => ({
    weekStart: isoDay(week.weekStart),
    entries: week.projects.flatMap((p) => week.days.map((d) => ({ projectId: p.id, date: isoDay(d.date), minutes: minutesAt(key(p.id, d.date)) ?? 0, note: notes.get(key(p.id, d.date)) ?? null }))).filter((e) => e.minutes > 0),
  });
  const explain = (err: unknown) => setProblem(err instanceof ApiError && err.fields ? Object.values(err.fields)[0] : undefined);

  const save = useTimeAction(() => api<Week>("/timesheets/week", { method: "PUT", body: body() }), "Saved.");
  const submit = useTimeAction(async () => {
    if (dirty) await api<Week>("/timesheets/week", { method: "PUT", body: body() });
    return api<Week>("/timesheets/week/submit", { method: "POST", body: { weekStart: isoDay(week.weekStart) } });
  }, "Submitted. Your approver has been notified.");
  const recall = useTimeAction(() => api<Week>("/timesheets/week/recall", { method: "POST", body: { weekStart: isoDay(week.weekStart) } }), "Recalled. You can change it and submit again.");
  const busy = save.isPending || submit.isPending || recall.isPending;
  const guard = (run: () => void) => {
    if (invalid.length) return setProblem("Enter hours as a number, for example 7.5 or 7:30.");
    setProblem(undefined);
    run();
  };
  const isCurrent = isoDay(week.weekStart) > shift(isoDay(week.today), -1);

  return (
    <section className="panel flex min-w-0 flex-col">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 pt-5 pb-4">
        {onWeek ? (
          <div className="flex items-center gap-1">
            <Button size="icon-sm" variant="ghost" aria-label="Previous week" onClick={() => onWeek(shift(isoDay(week.weekStart), -1))}><ChevronLeft aria-hidden /></Button>
            <Button size="icon-sm" variant="ghost" aria-label="Next week" disabled={isCurrent} onClick={() => onWeek(shift(isoDay(week.weekStart), 1))}><ChevronRight aria-hidden /></Button>
          </div>
        ) : null}
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{weekLabel(week.weekStart, week.weekEnd)}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {h(total)} logged of {h(week.expectedMinutes)} expected
            {week.decidedBy && week.status !== "DRAFT" ? ` · ${week.status === "APPROVED" ? "approved" : "sent back"} by ${week.decidedBy}` : ""}
          </p>
        </div>
        <SheetStatus status={week.status} />
      </header>

      {week.decisionNote && (week.status === "REJECTED" || week.status === "DRAFT") ? (
        <p role="status" className={cn("mx-5 mb-4 rounded-xl px-3.5 py-2.5 text-sm", week.status === "REJECTED" ? "bg-status-blocked/10" : "bg-muted/60")}>
          {week.decidedBy ? <span className="font-medium">{week.decidedBy}: </span> : null}
          {week.decisionNote}
        </p>
      ) : null}

      {week.projects.length === 0 ? (
        <p className="px-5 pb-5 text-sm text-muted-foreground">There is no project to log time on this week. Ask your manager to plan you on one.</p>
      ) : (
        // "relative" keeps visually hidden labels inside the scroll area instead of widening the page.
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[46rem] text-sm">
            <thead className="border-y text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 pr-3 pl-5 text-left font-medium">Project</th>
                {week.days.map((d) => (
                  <th key={d.date} scope="col" className={cn("w-[4.75rem] px-1 py-2 text-center font-medium", d.expectedMinutes === 0 && "opacity-70")}>
                    <span className="block text-foreground">{formatWeekday(d.date)}</span>
                    <span className="block font-normal">{dayNumber.format(new Date(d.date))}</span>
                  </th>
                ))}
                <th scope="col" className="w-16 py-2 pr-5 pl-2 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {week.projects.map((p) => (
                <tr key={p.id} className="border-b">
                  <th scope="row" className="py-2 pr-3 pl-5 text-left font-normal">
                    <span className="block font-medium">{p.name}</span>
                    <span className="block text-xs text-muted-foreground">{p.code} · {p.client ?? "Internal"} · {p.billable ? "billable" : "not billable"}</span>
                  </th>
                  {week.days.map((d) => {
                    const k = key(p.id, d.date);
                    const allowed = d.loggable && p.dates.includes(isoDay(d.date));
                    const bad = invalid.includes(k);
                    return (
                      <td key={d.date} className="px-1 py-1.5 text-center">
                        {editable && allowed ? (
                          <input
                            inputMode="decimal"
                            aria-label={`${p.name}, ${formatWeekday(d.date)} ${dayNumber.format(new Date(d.date))}, hours`}
                            aria-invalid={bad || undefined}
                            className={cn("h-9 w-full rounded-lg border border-input bg-transparent text-center text-sm tabular-nums transition-colors duration-150 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11 dark:bg-input/30", bad && "border-destructive")}
                            value={cells[k] ?? ""}
                            onChange={(e) => { setCells((c) => ({ ...c, [k]: e.target.value })); setProblem(undefined); }}
                          />
                        ) : (
                          <span className={cn("tabular-nums", !(minutesAt(k) ?? 0) && "text-muted-foreground/60")}>{(minutesAt(k) ?? 0) ? hoursText(minutesAt(k)!) : "·"}</span>
                        )}
                      </td>
                    );
                  })}
                  <td className="py-2 pr-5 pl-2 text-right font-medium tabular-nums">{rowTotal(p.id) ? h(rowTotal(p.id)) : "—"}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="text-xs">
              <tr className="border-b">
                <th scope="row" className="py-2.5 pr-3 pl-5 text-left text-sm font-semibold">Logged</th>
                {week.days.map((d) => <td key={d.date} className="px-1 py-2.5 text-center text-sm font-semibold tabular-nums">{dayTotal(d.date) ? h(dayTotal(d.date)) : "—"}</td>)}
                <td className="py-2.5 pr-5 pl-2 text-right text-sm font-semibold tabular-nums">{h(total)}</td>
              </tr>
              <tr className="text-muted-foreground">
                <th scope="row" className="py-2.5 pr-3 pl-5 text-left font-normal">Clocked in attendance</th>
                {week.days.map((d) => (
                  <td key={d.date} className="px-1 py-2.5 text-center tabular-nums">
                    {d.holiday ? <span title={d.holiday}>Holiday</span> : d.leave >= 1 ? "Leave" : d.attendanceMinutes ? hours(d.attendanceMinutes) : d.leave > 0 ? "½ leave" : "—"}
                  </td>
                ))}
                <td className="py-2.5 pr-5 pl-2 text-right tabular-nums">{h(week.days.reduce((n, d) => n + d.attendanceMinutes, 0))}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {problem || save.error || submit.error ? <p role="alert" className="px-5 pt-3 text-sm text-destructive">{problem ?? (save.error ?? submit.error)?.message}</p> : null}
      {editable || week.can.recall ? (
        <footer className="flex flex-wrap items-center justify-end gap-2 px-5 py-4">
          {editable ? <p className="mr-auto text-xs text-muted-foreground">Hours in quarters, for example 7.5 or 7:30.</p> : null}
          {week.can.recall ? (
            <Button variant="outline" disabled={busy} onClick={() => recall.mutate()}>
              {recall.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Undo2 aria-hidden />}
              Recall to change
            </Button>
          ) : null}
          {editable ? (
            <>
              <Button variant="outline" disabled={busy || !dirty} onClick={() => guard(() => save.mutate(undefined, { onError: explain }))}>
                {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
                Save draft
              </Button>
              <Button disabled={busy || total === 0} onClick={() => guard(() => submit.mutate(undefined, { onError: explain }))}>
                {submit.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
                Submit for approval
              </Button>
            </>
          ) : null}
        </footer>
      ) : <div className="pb-2" />}
    </section>
  );
}
