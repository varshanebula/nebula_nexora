"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { useState } from "react";
import { Panel } from "@/components/shared/panel";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { isoDay, type Person } from "@/lib/time";
import { h } from "@/lib/timesheets";
import { cn } from "@/lib/utils";

interface Row {
  employee: Person;
  availableMinutes: number;
  loggedMinutes: number;
  billableMinutes: number;
  draftMinutes: number;
  loggedPercent: number | null;
  billablePercent: number | null;
  allocatedPercent: number;
  leavingOn: string | null;
}
interface Data {
  from: string;
  to: string;
  departments: { id: string; name: string }[];
  totals: { people: number; availableMinutes: number; loggedMinutes: number; billableMinutes: number; loggedPercent: number | null; billablePercent: number | null; unallocated: number; overAllocated: number };
  rows: Row[];
  projects: { id: string; name: string; code: string; client: string | null; billable: boolean; minutes: number; people: number }[];
}

const shift = (iso: string, days: number) => new Date(new Date(`${iso}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
/** The Sunday that ended the last complete week. */
const lastSunday = (today: string) => shift(today, -(((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) + 1));

/**
 * A person's time as one thin bar: billable, then other logged time, against
 * the time they were available. The figures beside it carry the exact values.
 */
function TimeBar({ row }: { row: Row }) {
  if (!row.availableMinutes) return <span className="text-xs text-muted-foreground">No working time in this period</span>;
  const scale = Math.max(row.availableMinutes, row.loggedMinutes);
  const billable = (row.billableMinutes / scale) * 100;
  const other = ((row.loggedMinutes - row.billableMinutes) / scale) * 100;
  return (
    <div className="flex h-2.5 w-full gap-[2px] overflow-hidden rounded-full bg-muted" role="img" aria-label={`${row.billablePercent}% billable, ${row.loggedPercent}% logged in total`} title={`${h(row.billableMinutes)} billable · ${h(row.loggedMinutes - row.billableMinutes)} other · ${h(row.availableMinutes)} available`}>
      {billable > 0 ? <div className="h-full bg-[var(--viz-1)]" style={{ width: `${billable}%` }} /> : null}
      {other > 0 ? <div className="h-full bg-[var(--viz-2)]" style={{ width: `${other}%` }} /> : null}
    </div>
  );
}

export function Utilisation({ today, orgWide }: { today: string; orgWide: boolean }) {
  const [weeks, setWeeks] = useState(4);
  const [departmentId, setDepartmentId] = useState("");
  const to = lastSunday(isoDay(today));
  const from = shift(to, -(weeks * 7 - 1));
  const { data, error, isPending, isPlaceholderData, refetch } = useQuery({ queryKey: ["utilisation", from, to, departmentId], queryFn: () => api<Data>("/utilisation", { query: { from, to, departmentId } }), placeholderData: keepPreviousData });

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[12rem_14rem]">
        <NativeSelect aria-label="Period" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
          <option value={1}>Last week</option>
          <option value={4}>Last 4 weeks</option>
          <option value={8}>Last 8 weeks</option>
          <option value={13}>Last 13 weeks</option>
        </NativeSelect>
        {orgWide ? (
          <NativeSelect aria-label="Department" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">All departments</option>
            {data?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </NativeSelect>
        ) : null}
      </div>
      {isPending ? <Skeleton className="h-64 rounded-2xl" /> : error ? <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div> : (
        <div className={cn("flex flex-col gap-5 transition-opacity duration-150", isPlaceholderData && "opacity-60")} aria-busy={isPlaceholderData}>
          <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              ["Time logged", data.totals.loggedPercent, "%", `${h(data.totals.loggedMinutes)} of ${h(data.totals.availableMinutes)} available`, false],
              ["Billable", data.totals.billablePercent, "%", `${h(data.totals.billableMinutes)} on billable projects`, false],
              ["Not on any project", data.totals.unallocated, "", "No planned allocation today", false],
              ["Planned over 100%", data.totals.overAllocated, "", "Across active projects today", data.totals.overAllocated > 0],
            ].map(([label, value, unit, hint, warn]) => (
              <li key={String(label)} className="panel px-4 py-3.5">
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className={cn("mt-0.5 text-2xl font-semibold tracking-tight tabular-nums", value === null ? "text-muted-foreground" : warn && "text-status-risk")}>{value === null ? "—" : value}{value !== null && unit ? <span className="ml-0.5 text-sm font-medium text-muted-foreground">{unit}</span> : null}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{value === null ? "No working time in this period" : hint}</p>
              </li>
            ))}
          </ul>

          <div className="grid grid-cols-1 gap-5 *:min-w-0 xl:grid-cols-[1fr_20rem]">
            <Panel title="By person" description={`${formatDate(data.from)} to ${formatDate(data.to)}. Submitted and approved timesheets only; available time excludes holidays and approved leave.`} bodyClassName="px-0 pb-0">
              {data.rows.length ? (
                <>
                  <ul className="flex flex-wrap gap-x-5 gap-y-1 px-5 pb-3 text-xs text-muted-foreground" aria-label="Legend">
                    <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-[3px] bg-[var(--viz-1)]" aria-hidden />Billable</li>
                    <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-[3px] bg-[var(--viz-2)]" aria-hidden />Other logged time</li>
                    <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-[3px] bg-muted" aria-hidden />Available, not logged</li>
                  </ul>
                  <div className="relative overflow-x-auto">
                    <table className="w-full min-w-[44rem] text-sm">
                      <thead className="border-y text-xs text-muted-foreground">
                        <tr>
                          <th scope="col" className="py-2 pr-3 pl-5 text-left font-medium">Person</th>
                          <th scope="col" className="w-[30%] px-3 py-2 text-left font-medium">Time</th>
                          <th scope="col" className="px-3 py-2 text-right font-medium">Logged</th>
                          <th scope="col" className="px-3 py-2 text-right font-medium">Billable</th>
                          <th scope="col" className="py-2 pr-5 pl-3 text-right font-medium">Planned now</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.rows.map((r) => (
                          <tr key={r.employee.id} className="border-b last:border-0">
                            <th scope="row" className="py-2.5 pr-3 pl-5 text-left font-normal">
                              <span className="block font-medium">{r.employee.name}</span>
                              <span className="block text-xs text-muted-foreground">
                                {r.employee.department ?? r.employee.jobTitle}
                                {r.leavingOn ? <span className="text-status-risk"> · leaves {formatDate(r.leavingOn)}</span> : null}
                                {r.draftMinutes ? <span className="text-status-risk"> · {h(r.draftMinutes)} not submitted</span> : null}
                              </span>
                            </th>
                            <td className="px-3 py-2.5"><TimeBar row={r} /></td>
                            <td className="px-3 py-2.5 text-right tabular-nums">{r.loggedPercent === null ? "—" : `${r.loggedPercent}%`}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums">{r.billablePercent === null ? "—" : `${r.billablePercent}%`}</td>
                            <td className={cn("py-2.5 pr-5 pl-3 text-right tabular-nums", r.allocatedPercent > 100 ? "font-semibold text-status-risk" : r.allocatedPercent === 0 && "text-muted-foreground")}>{r.allocatedPercent === 0 ? "None" : `${r.allocatedPercent}%`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <EmptyState compact icon={Users} title="Nobody to show for this period" />
              )}
            </Panel>
            <Panel title="By project" description="Hours logged in the period">
              {data.projects.length ? (
                <ul className="flex flex-col gap-3.5">
                  {data.projects.map((p) => {
                    const max = data.projects[0]!.minutes || 1;
                    return (
                      <li key={p.id} title={`${p.name}: ${h(p.minutes)}`}>
                        <div className="flex items-baseline justify-between gap-3 text-sm">
                          <span className="min-w-0 truncate">{p.name}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">{p.billable ? "billable" : "not billable"} · {p.people} {p.people === 1 ? "person" : "people"}</span>
                        </div>
                        <div className="mt-1 flex items-center gap-2">
                          <div className={cn("h-2.5 rounded-r-[4px]", p.billable ? "bg-[var(--viz-1)]" : "bg-[var(--viz-2)]")} style={{ width: `max(2px, ${(p.minutes / max) * 78}%)` }} />
                          <span className="text-xs font-semibold tabular-nums">{h(p.minutes)}</span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No time was logged in this period.</p>
              )}
            </Panel>
          </div>
        </div>
      )}
    </div>
  );
}
