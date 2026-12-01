"use client";

import {
  Activity,
  ArrowLeftRight,
  ArrowRight,
  BookOpenCheck,
  CalendarDays,
  ClipboardCheck,
  Hourglass,
  PartyPopper,
  TriangleAlert,
  OctagonX,
  UserMinus,
  UserPlus,
  UserRoundX,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { Panel } from "@/components/shared/panel";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { ReadinessBadge, ReadinessBar } from "@/components/shared/readiness";
import { EmptyState } from "@/components/shared/states";
import { daysUntil, formatShortDate, formatWeekday, relativeDay, timeAgo } from "@/lib/format";
import { READINESS, READINESS_ORDER, TRANSITION } from "@/lib/labels";
import { caseHref, OWNER_ROLE, type OwnerRole } from "@/lib/transitions";
import { cn } from "@/lib/utils";
import type { DashboardData } from "./types";

const employeeLink = "rounded-sm font-medium hover:underline";

// ── Headline numbers ──

export function HeadlineStats({ stats }: { stats: DashboardData["stats"] }) {
  const tiles: { label: string; value: number; hint: string; icon: LucideIcon; tone: string }[] = [
    { label: "Active transitions", value: stats.activeTransitions, hint: "Across onboarding, moves and departures", icon: Workflow, tone: "text-lavender bg-lavender/12" },
    { label: "Ready to join", value: stats.readyToJoin, hint: "All critical requirements complete", icon: READINESS.READY.icon, tone: "text-status-ready bg-status-ready/12" },
    { label: "At risk", value: stats.atRisk, hint: "Overdue or close to the deadline", icon: READINESS.AT_RISK.icon, tone: "text-status-risk bg-status-risk/12" },
    { label: "Blocked", value: stats.blocked, hint: "A critical requirement cannot proceed", icon: READINESS.BLOCKED.icon, tone: "text-status-blocked bg-status-blocked/12" },
  ];
  return (
    <section aria-label="Summary" className="panel grid grid-cols-2 lg:grid-cols-4">
      {tiles.map((t, i) => (
        <div key={t.label} className={cn("flex items-start gap-3 p-5", i % 2 === 1 && "border-l", i >= 2 && "border-t lg:border-t-0", i === 2 && "lg:border-l")}>
          <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-xl", t.tone)}>
            <t.icon className="size-[1.125rem]" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-medium text-muted-foreground">{t.label}</p>
            <p className="mt-0.5 text-3xl leading-none font-semibold tracking-tight tabular-nums">{t.value}</p>
            <p className="mt-1.5 hidden text-xs text-muted-foreground sm:block">{t.hint}</p>
          </div>
        </div>
      ))}
    </section>
  );
}

// ── Readiness overview ──

export function ReadinessOverview({ readiness }: { readiness: DashboardData["readiness"] }) {
  const total = readiness.cases.length;
  const cases = [...readiness.cases].sort(
    (a, b) => READINESS_ORDER.indexOf(a.status) - READINESS_ORDER.indexOf(b.status) || a.daysToTarget - b.daysToTarget,
  );

  return (
    <Panel title="Readiness" description="Based on critical requirements, dependencies and deadlines — not just task counts">
      {total === 0 ? (
        <EmptyState compact icon={Workflow} title="No active transitions" description="When someone is joining, moving or leaving, their readiness appears here." />
      ) : (
        <>
          {/* Distribution: one segmented bar, with the legend carrying the numbers. */}
          <div className="flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden>
            {READINESS_ORDER.filter((s) => readiness.distribution[s] > 0).map((s) => (
              <div key={s} className={cn("h-full rounded-full", READINESS[s].bar)} style={{ flexGrow: readiness.distribution[s] }} />
            ))}
          </div>
          <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
            {READINESS_ORDER.map((s) => (
              <li key={s} className="flex items-center gap-1.5 text-muted-foreground">
                <span className={cn("size-2 rounded-full", READINESS[s].bar)} aria-hidden />
                {READINESS[s].label}
                <span className="font-semibold text-foreground tabular-nums">{readiness.distribution[s]}</span>
              </li>
            ))}
          </ul>

          <ul className="mt-4 flex flex-col">
            {cases.map((c) => {
              const t = TRANSITION[c.type];
              return (
                <li key={c.id} className="flex flex-col gap-3 border-t py-3 last:pb-0 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <PersonAvatar name={c.employee.fullName} src={c.employee.avatarUrl} />
                    <div className="min-w-0">
                      <Link href={caseHref(c.type, c.id)} className={cn(employeeLink, "block truncate text-sm")}>
                        {c.employee.fullName}
                      </Link>
                      <p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                        <t.icon className="size-3.5 shrink-0" aria-hidden />
                        <span className="truncate">
                          {t.label} · {t.verb(c.daysToTarget)}
                        </span>
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 sm:w-72 sm:shrink-0">
                    <div className="min-w-0 flex-1">
                      <div className="mb-1.5 flex items-baseline justify-between text-xs">
                        <span className="text-muted-foreground tabular-nums">
                          {c.completedTasks}/{c.totalTasks} tasks
                        </span>
                        <span className="font-semibold tabular-nums">{c.score}%</span>
                      </div>
                      <ReadinessBar score={c.score} status={c.status} label={`Readiness score for ${c.employee.fullName}`} />
                    </div>
                    <ReadinessBadge status={c.status} className="w-[6.5rem] justify-center" />
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Panel>
  );
}

// ── Risks and blockers ──

export function NeedsAttention({ issues }: { issues: DashboardData["issues"] }) {
  return (
    <Panel title="Risks and blockers" description={issues.length ? "What is stopping people from being ready" : undefined}>
      {issues.length === 0 ? (
        <EmptyState compact icon={PartyPopper} title="No blockers or risks" description="Every active transition is on track." />
      ) : (
        <ul className="flex flex-col gap-3">
          {issues.map((i) => {
            const blocker = i.severity === "critical";
            const Icon = blocker ? OctagonX : TriangleAlert;
            return (
              <li key={`${i.caseId}-${i.taskId}`} className="rounded-xl border bg-muted/40 p-3">
                <div className="flex items-start gap-2.5">
                  <Icon className={cn("mt-0.5 size-4 shrink-0", blocker ? "text-status-blocked" : "text-status-risk")} aria-hidden />
                  <div className="min-w-0 flex-1 text-sm">
                    <p>
                      <span className={cn("font-semibold", blocker ? "text-status-blocked" : "text-status-risk")}>{blocker ? "Blocker" : "Risk"}</span>
                      <span className="text-muted-foreground"> · </span>
                      <Link href={caseHref(i.caseType, i.caseId)} className={employeeLink}>
                        {i.employee.fullName}
                      </Link>
                    </p>
                    <p className="mt-1 font-medium">{i.taskTitle}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{i.reason}</p>
                    {i.dependencyChain.length > 1 ? (
                      <p className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                        <span className="sr-only">Dependency chain:</span>
                        {i.dependencyChain.map((step, n) => (
                          <span key={step} className="flex items-center gap-1">
                            {n > 0 ? <ArrowRight className="size-3" aria-hidden /> : null}
                            {step}
                          </span>
                        ))}
                      </p>
                    ) : null}
                    <p className="mt-2 text-xs">
                      <span className="text-muted-foreground">Owner: </span>
                      {i.responsible ? (
                        <span className="font-medium">
                          {i.responsible} <span className="font-normal text-muted-foreground">({OWNER_ROLE[i.ownerRole as OwnerRole] ?? i.ownerRole})</span>
                        </span>
                      ) : (
                        <span className="font-medium text-status-risk">Unassigned ({OWNER_ROLE[i.ownerRole as OwnerRole] ?? i.ownerRole})</span>
                      )}
                    </p>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

// ── Pipeline (secondary numbers) ──

export function Pipeline({ stats, horizonDays }: { stats: DashboardData["stats"]; horizonDays: number }) {
  const rows: { label: string; value: number; icon: LucideIcon; warn?: boolean }[] = [
    { label: `Joining in the next ${horizonDays} days`, value: stats.upcomingJoiners, icon: UserPlus },
    { label: `Leaving in the next ${horizonDays} days`, value: stats.upcomingDepartures, icon: UserMinus },
    { label: "Internal moves in progress", value: stats.internalTransfers, icon: ArrowLeftRight },
    { label: "Knowledge handovers not yet verified", value: stats.knowledgeHandoversPending, icon: BookOpenCheck },
    { label: "Critical responsibilities without a successor", value: stats.criticalWithoutSuccessor, icon: UserRoundX, warn: stats.criticalWithoutSuccessor > 0 },
  ];
  return (
    <Panel title="Pipeline">
      <dl className="flex flex-col">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center gap-3 py-2.5 not-last:border-b">
            <r.icon className={cn("size-4 shrink-0", r.warn ? "text-status-risk" : "text-muted-foreground")} aria-hidden />
            <dt className="flex-1 text-sm text-muted-foreground">{r.label}</dt>
            <dd className={cn("text-sm font-semibold tabular-nums", r.warn && "text-status-risk")}>{r.value}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

// ── Upcoming timeline ──

export function Timeline({ timeline, horizonDays }: { timeline: DashboardData["timeline"]; horizonDays: number }) {
  return (
    <Panel title="Upcoming" description={`Joining dates, moves and last days in the next ${horizonDays} days`}>
      {timeline.length === 0 ? (
        <EmptyState compact icon={CalendarDays} title="Nothing scheduled" description={`No one is joining, moving or leaving in the next ${horizonDays} days.`} />
      ) : (
        <ol className="relative flex flex-col gap-4 before:absolute before:top-2 before:bottom-2 before:left-[1.4375rem] before:w-px before:bg-border">
          {timeline.map((e) => {
            const t = TRANSITION[e.type];
            return (
              <li key={e.caseId} className="relative flex items-center gap-3">
                <time dateTime={e.date} className="z-10 flex w-[2.875rem] shrink-0 flex-col items-center rounded-lg border bg-card py-1 leading-tight">
                  <span className="text-[0.625rem] font-medium text-muted-foreground uppercase">{formatWeekday(e.date)}</span>
                  <span className="text-xs font-semibold tabular-nums">{formatShortDate(e.date)}</span>
                </time>
                <div className="min-w-0 flex-1">
                  <Link href={caseHref(e.type, e.caseId)} className={cn(employeeLink, "block truncate text-sm")}>
                    {e.employee.fullName}
                  </Link>
                  <p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                    <t.icon className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate">
                      {t.milestone} · {relativeDay(e.date)}
                      {e.status === "PENDING_APPROVAL" ? " · awaiting approval" : ""}
                    </span>
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Panel>
  );
}

// ── Recent activity ──

export function RecentActivity({ activity }: { activity: DashboardData["activity"] }) {
  return (
    <Panel title="Recent activity">
      {activity.length === 0 ? (
        <EmptyState compact icon={Activity} title="No activity yet" description="Changes to transitions, tasks and handovers are recorded here." />
      ) : (
        <ul className="flex flex-col">
          {activity.map((a) => (
            <li key={a.id} className="flex items-start gap-3 py-2.5 not-last:border-b">
              <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary/70" aria-hidden />
              <p className="min-w-0 flex-1 text-sm">{a.summary}</p>
              <time dateTime={a.createdAt} className="shrink-0 text-xs text-muted-foreground">
                {timeAgo(a.createdAt)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ── My tasks ──

export function MyTasks({ tasks }: { tasks: DashboardData["myTasks"] }) {
  return (
    <Panel title="My open tasks" description={tasks.length ? "Soonest due first" : undefined}>
      {tasks.length === 0 ? (
        <EmptyState compact icon={ClipboardCheck} title="No open tasks" description="Tasks assigned to you in active transitions will appear here." />
      ) : (
        <ul className="flex flex-col">
          {tasks.map((t) => {
            const overdue = daysUntil(t.dueDate) < 0;
            return (
              <li key={t.id} className="flex items-start gap-3 py-2.5 not-last:border-b">
                <Hourglass className={cn("mt-0.5 size-4 shrink-0", t.status === "BLOCKED" ? "text-status-blocked" : overdue ? "text-status-risk" : "text-muted-foreground")} aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    <Link href={caseHref(t.caseType, t.caseId)} className="hover:underline">
                      {t.title}
                    </Link>
                    {t.isCritical ? <span className="ml-1.5 rounded-full bg-status-blocked/12 px-1.5 py-0.5 text-[0.625rem] font-semibold text-status-blocked">Critical</span> : null}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {TRANSITION[t.caseType].label} ·{" "}
                    <Link href={`/employees/${t.employee.id}`} className="hover:underline">
                      {t.employee.fullName}
                    </Link>
                  </p>
                </div>
                <span className={cn("shrink-0 text-xs", t.status === "BLOCKED" ? "font-medium text-status-blocked" : overdue ? "font-medium text-status-risk" : "text-muted-foreground")}>
                  {t.status === "BLOCKED" ? "Blocked" : `Due ${relativeDay(t.dueDate)}`}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
