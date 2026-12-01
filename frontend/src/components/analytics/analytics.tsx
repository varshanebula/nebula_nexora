"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ChartColumn, Table2 } from "lucide-react";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { RequirePermission } from "@/components/shared/require-permission";
import { ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { READINESS, READINESS_ORDER, type ReadinessStatus } from "@/lib/labels";
import { cn } from "@/lib/utils";

interface Counts {
  total: number;
  active: number;
  completed: number;
  cancelled: number;
  awaitingApproval: number;
  delayed: number;
}
interface Data {
  range: { days: number; from: string; to: string };
  departments: { id: string; name: string }[];
  volume: { month: string; ONBOARDING: number; INTERNAL: number; OFFBOARDING: number }[];
  onboarding: Counts & {
    distribution: Record<ReadinessStatus, number>;
    avgDaysToReady: number | null;
    measuredForReadiness: number;
    taskCompletion: number | null;
    commonBlockers: { title: string; count: number }[];
    byDepartment: { department: string; cases: number; avgDaysToReady: number | null; delayed: number; blocked: number }[];
  };
  offboarding: Counts & {
    responsibilities: number;
    handoverCompletion: number | null;
    responsibilityPlanned: number | null;
    missingSuccessor: number;
    knowledgeItems: number;
    knowledgeValidation: number | null;
    accessEntries: number;
    accessReviewCompletion: number | null;
    accessChangesConfirmed: number | null;
  };
  internal: Counts & { avgDurationDays: number | null; workflowCompletion: number | null; departmentMovement: { from: string; to: string; count: number }[] };
}

// Series colours are fixed to the entity, validated for both themes (see globals.css).
const SERIES = [
  { key: "ONBOARDING", label: "Onboarding", color: "var(--viz-1)" },
  { key: "INTERNAL", label: "Internal moves", color: "var(--viz-2)" },
  { key: "OFFBOARDING", label: "Offboarding", color: "var(--viz-3)" },
] as const;
const monthLabel = (m: string, long = false) => new Intl.DateTimeFormat("en-GB", { month: long ? "long" : "short", year: long ? "numeric" : undefined, timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));

/** A single figure. "No data" is shown as such, never as zero. */
function Stat({ label, value, unit, hint, warn }: { label: string; value: number | null; unit?: string; hint?: string; warn?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("mt-0.5 text-2xl font-semibold tracking-tight tabular-nums", value === null ? "text-muted-foreground" : warn && value > 0 && "text-status-risk")}>
        {value === null ? "—" : value}
        {value !== null && unit ? <span className="ml-0.5 text-sm font-medium text-muted-foreground">{unit}</span> : null}
      </p>
      <p className="mt-0.5 text-xs text-muted-foreground">{value === null ? "No data in this period" : hint}</p>
    </div>
  );
}

/** A percentage with a thin bar. The number is the label; the bar is the picture of it. */
function Meter({ label, value, of }: { label: string; value: number | null; of: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className={cn("font-semibold tabular-nums", value === null && "font-normal text-muted-foreground")}>{value === null ? "No data" : `${value}%`}</span>
      </div>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value ?? undefined} className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
        {value !== null ? <div className="h-full rounded-full bg-primary" style={{ width: `${value}%` }} /> : null}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{of}</p>
    </div>
  );
}

/** Ranked horizontal bars: one hue, value at the tip, longest first. */
function RankedBars({ rows, unit }: { rows: { label: string; value: number; note?: string }[]; unit: string }) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((r) => (
        <li key={r.label} title={`${r.label}: ${r.value} ${unit}`}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">{r.label}</span>
            {r.note ? <span className="shrink-0 text-xs text-muted-foreground">{r.note}</span> : null}
          </div>
          <div className="mt-1 flex items-center gap-2">
            <div className="h-2.5 rounded-r-[4px] bg-[var(--viz-1)]" style={{ width: `max(2px, ${(r.value / max) * 82}%)` }} />
            <span className="text-xs font-semibold tabular-nums">{r.value}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function VolumeChart({ volume }: { volume: Data["volume"] }) {
  const [table, setTable] = useState(false);
  const total = volume.reduce((n, m) => n + m.ONBOARDING + m.INTERNAL + m.OFFBOARDING, 0);
  const data = volume.map((m) => ({ ...m, label: monthLabel(m.month) }));
  return (
    <Panel
      title="Transitions started"
      description="By month and type"
      action={
        <Button variant="ghost" size="sm" aria-pressed={table} onClick={() => setTable((t) => !t)}>
          {table ? <ChartColumn aria-hidden /> : <Table2 aria-hidden />}
          {table ? "Show chart" : "Show as table"}
        </Button>
      }
    >
      {total === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">No transitions were started in this period.</p>
      ) : table ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 pr-3 text-left font-medium">Month</th>
                {SERIES.map((s) => <th key={s.key} scope="col" className="px-3 py-2 text-right font-medium">{s.label}</th>)}
                <th scope="col" className="py-2 pl-3 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {volume.map((m) => (
                <tr key={m.month} className="border-b last:border-0">
                  <th scope="row" className="py-2 pr-3 text-left font-normal">{monthLabel(m.month, true)}</th>
                  {SERIES.map((s) => <td key={s.key} className="px-3 py-2 text-right tabular-nums">{m[s.key]}</td>)}
                  <td className="py-2 pl-3 text-right font-semibold tabular-nums">{m.ONBOARDING + m.INTERNAL + m.OFFBOARDING}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <ul className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground" aria-label="Legend">
            {SERIES.map((s) => (
              <li key={s.key} className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-[3px]" style={{ background: s.color }} aria-hidden />
                {s.label}
              </li>
            ))}
          </ul>
          <div className="h-64" role="img" aria-label={`Stacked column chart of transitions started per month. ${total} in total. Use “Show as table” for the figures.`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: -18 }} barCategoryGap="30%">
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "var(--border)" }} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
                <Tooltip
                  cursor={{ fill: "var(--accent)", opacity: 0.5 }}
                  content={({ active, payload, label }) =>
                    active && payload?.length ? (
                      <div className="glass rounded-lg px-3 py-2 text-xs">
                        <p className="mb-1 font-semibold">{label}</p>
                        {SERIES.map((s) => (
                          <p key={s.key} className="flex items-center justify-between gap-4">
                            <span className="flex items-center gap-1.5 text-muted-foreground">
                              <span className="size-2 rounded-[2px]" style={{ background: s.color }} aria-hidden />
                              {s.label}
                            </span>
                            <span className="font-semibold tabular-nums">{Number(payload.find((p) => p.dataKey === s.key)?.value ?? 0)}</span>
                          </p>
                        ))}
                      </div>
                    ) : null
                  }
                />
                {/* A 2px stroke in the surface colour separates the segments; only the top one is rounded. */}
                {SERIES.map((s, i) => (
                  <Bar key={s.key} dataKey={s.key} name={s.label} stackId="a" fill={s.color} stroke="var(--card)" strokeWidth={2} maxBarSize={24} radius={i === SERIES.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </Panel>
  );
}

export function Analytics() {
  const [days, setDays] = useState(180);
  const [departmentId, setDepartmentId] = useState("");
  const { data, error, isPending, isPlaceholderData, refetch } = useQuery({
    queryKey: ["analytics", days, departmentId],
    queryFn: () => api<Data>("/analytics", { query: { days, departmentId } }),
    placeholderData: (prev) => prev,
  });

  return (
    <RequirePermission permission="analytics:view">
      <PageHeader title="Analytics" description="How transitions are going, from the records. Figures cover transitions started in the chosen period." />
      {/* One row of filters above everything they affect. */}
      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-[12rem_14rem]">
        <NativeSelect aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
          <option value={180}>Last 6 months</option>
          <option value={365}>Last 12 months</option>
        </NativeSelect>
        <NativeSelect aria-label="Department" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
          <option value="">All departments</option>
          {data?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </NativeSelect>
      </div>

      {isPending ? (
        <div className="grid gap-5 lg:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-72 rounded-2xl" />)}</div>
      ) : error ? (
        <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>
      ) : (
        <div className={cn("flex flex-col gap-5 transition-opacity duration-150", isPlaceholderData && "opacity-60")} aria-busy={isPlaceholderData}>
          <VolumeChart volume={data.volume} />

          <section aria-labelledby="an-onboarding" className="flex flex-col gap-5">
            <h2 id="an-onboarding" className="text-sm font-semibold">Onboarding</h2>
            <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-3">
              <Panel className="lg:col-span-2">
                <div className="grid grid-cols-2 gap-5 sm:grid-cols-4">
                  <Stat label="Started" value={data.onboarding.total} hint={`${data.onboarding.active} active · ${data.onboarding.completed} completed`} />
                  <Stat label="Time to readiness" value={data.onboarding.avgDaysToReady} unit="days" hint={`Average over ${data.onboarding.measuredForReadiness} that reached ready`} />
                  <Stat label="Delayed" value={data.onboarding.delayed} warn hint="Past the joining date and not complete" />
                  <Stat label="Tasks complete" value={data.onboarding.taskCompletion} unit="%" hint="Across all onboarding workflows" />
                </div>
                <h3 className="mt-6 mb-2 text-xs font-semibold">Readiness of active onboardings</h3>
                {data.onboarding.active === 0 ? (
                  <p className="text-sm text-muted-foreground">None are active.</p>
                ) : (
                  <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {READINESS_ORDER.map((s) => {
                      const Icon = READINESS[s].icon;
                      return (
                        <li key={s} className="rounded-xl border px-3 py-2.5">
                          <p className={cn("flex items-center gap-1.5 text-xs font-medium", READINESS[s].text)}>
                            <Icon className="size-3.5" aria-hidden />
                            {READINESS[s].label}
                          </p>
                          <p className="mt-0.5 text-xl font-semibold tabular-nums">{data.onboarding.distribution[s]}</p>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Panel>
              <Panel title="Common blockers" description="Tasks marked as blocked, by how often">
                {data.onboarding.commonBlockers.length ? <RankedBars unit="times" rows={data.onboarding.commonBlockers.map((b) => ({ label: b.title, value: b.count }))} /> : <p className="text-sm text-muted-foreground">Nothing was marked as blocked in this period.</p>}
              </Panel>
            </div>
            <Panel title="By department" description="Onboardings started, with average days to readiness where it was reached">
              {data.onboarding.byDepartment.length ? (
                <RankedBars unit="onboardings" rows={data.onboarding.byDepartment.map((d) => ({ label: d.department, value: d.cases, note: [d.avgDaysToReady !== null ? `${d.avgDaysToReady} days to ready` : "not yet ready", d.blocked ? `${d.blocked} blocked` : "", d.delayed ? `${d.delayed} delayed` : ""].filter(Boolean).join(" · ") }))} />
              ) : (
                <p className="text-sm text-muted-foreground">No onboardings in this period.</p>
              )}
            </Panel>
          </section>

          <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-2">
            <section aria-labelledby="an-offboarding" className="flex flex-col gap-3">
              <h2 id="an-offboarding" className="text-sm font-semibold">Offboarding</h2>
              <Panel className="flex-1">
                <div className="grid grid-cols-3 gap-5">
                  <Stat label="Started" value={data.offboarding.total} hint={`${data.offboarding.active} active`} />
                  <Stat label="Missing successor" value={data.offboarding.missingSuccessor} warn hint="Responsibilities on open cases" />
                  <Stat label="Delayed" value={data.offboarding.delayed} warn hint="Past the last day, not complete" />
                </div>
                <div className="mt-6 flex flex-col gap-4">
                  <Meter label="Responsibilities with a plan" value={data.offboarding.responsibilityPlanned} of={`Of ${data.offboarding.responsibilities} responsibilities being handed over`} />
                  <Meter label="Handovers validated" value={data.offboarding.handoverCompletion} of="Validated by whoever takes them on" />
                  <Meter label="Knowledge validated by successor" value={data.offboarding.knowledgeValidation} of={`Of ${data.offboarding.knowledgeItems} knowledge items`} />
                  <Meter label="Access review decided" value={data.offboarding.accessReviewCompletion} of={`Of ${data.offboarding.accessEntries} access entries`} />
                  <Meter label="Access changes confirmed" value={data.offboarding.accessChangesConfirmed} of="Of changes that were decided" />
                </div>
              </Panel>
            </section>

            <section aria-labelledby="an-internal" className="flex flex-col gap-3">
              <h2 id="an-internal" className="text-sm font-semibold">Internal moves</h2>
              <Panel className="flex-1">
                <div className="grid grid-cols-3 gap-5">
                  <Stat label="Started" value={data.internal.total} hint={`${data.internal.active} active · ${data.internal.awaitingApproval} awaiting approval`} />
                  <Stat label="Duration" value={data.internal.avgDurationDays} unit="days" hint="Approval to completion, average" />
                  <Stat label="Delayed" value={data.internal.delayed} warn hint="Past the effective date" />
                </div>
                <div className="mt-6">
                  <Meter label="Workflow tasks complete" value={data.internal.workflowCompletion} of="Across all internal-move workflows" />
                </div>
                <h3 className="mt-6 mb-2 text-xs font-semibold">Movement between departments</h3>
                {data.internal.departmentMovement.length ? (
                  <ul className="flex flex-col">
                    {data.internal.departmentMovement.map((m) => (
                      <li key={`${m.from}-${m.to}`} className="flex items-center gap-2 border-b py-2 text-sm last:border-0">
                        <span>{m.from}</span>
                        <ArrowRight className="size-3.5 text-muted-foreground" aria-label="to" />
                        <span className="flex-1">{m.to}</span>
                        <span className="font-semibold tabular-nums">{m.count}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">Nobody changed department in this period.</p>
                )}
              </Panel>
            </section>
          </div>
        </div>
      )}
    </RequirePermission>
  );
}
