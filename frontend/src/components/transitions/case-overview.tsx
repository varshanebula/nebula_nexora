"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Search, SearchX, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/shared/page-header";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { ReadinessBadge, ReadinessBar } from "@/components/shared/readiness";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { daysUntil, formatDate } from "@/lib/format";
import { TRANSITION, type TransitionType } from "@/lib/labels";
import { CASE_STATUS, caseHref, type CaseList, type CaseStatus } from "@/lib/transitions";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 10;
type Tab = "open" | CaseStatus;
const TABS: { value: Tab; label: string }[] = [
  { value: "open", label: "In progress" },
  { value: "DRAFT", label: "Drafts" },
  { value: "PENDING_APPROVAL", label: "Awaiting approval" },
  { value: "ACTIVE", label: "Active" },
  { value: "COMPLETED", label: "Completed" },
  { value: "CANCELLED", label: "Cancelled" },
];

/** List of transition cases of one type, with status tabs, search and readiness at a glance. */
export function CaseOverview({
  type,
  title,
  description,
  actions,
  banner,
  empty,
}: {
  type: TransitionType;
  title: string;
  description: string;
  actions?: React.ReactNode;
  /** Shown between the page heading and the list. */
  banner?: React.ReactNode;
  empty: { icon: LucideIcon; title: string; description: string; action?: React.ReactNode };
}) {
  const [tab, setTab] = useState<Tab>("open");
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(text.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [text]);

  const { data, error, isPending, isPlaceholderData, refetch } = useQuery({
    queryKey: ["cases", "list", type, tab, q, page],
    queryFn: ({ signal }) => api<CaseList>("/transitions", { query: { type, status: tab, q, page, pageSize: PAGE_SIZE }, signal }),
    placeholderData: (prev) => prev,
  });
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const count = (t: Tab) => (!data ? undefined : t === "open" ? (data.counts.DRAFT ?? 0) + (data.counts.PENDING_APPROVAL ?? 0) + (data.counts.ACTIVE ?? 0) : (data.counts[t] ?? 0));
  const nothingAtAll = data && Object.keys(data.counts).length === 0;
  const meta = TRANSITION[type];

  return (
    <>
      <PageHeader title={title} description={description} actions={actions} />
      {banner}

      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <div role="group" aria-label="Filter by status" className="flex w-max gap-1">
            {TABS.map((t) => (
              <button
                key={t.value}
                type="button"
                aria-pressed={tab === t.value}
                onClick={() => {
                  setTab(t.value);
                  setPage(1);
                }}
                className={cn(
                  "flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium whitespace-nowrap transition-colors duration-150 pointer-coarse:h-11",
                  tab === t.value ? "bg-accent text-foreground ring-1 ring-border" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t.label}
                {count(t.value) ? <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums">{count(t.value)}</span> : null}
              </button>
            ))}
          </div>
        </div>
        <div className="relative lg:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            aria-label="Search by employee name"
            placeholder="Search by employee name"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="h-10 w-full rounded-lg border border-input bg-transparent pr-3 pl-9 text-sm transition-colors duration-150 outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11 dark:bg-input/30"
          />
        </div>
      </div>

      <div className={cn("panel overflow-hidden transition-opacity duration-150", isPlaceholderData && "opacity-60")} aria-busy={isPending || isPlaceholderData}>
        {isPending ? (
          <div className="space-y-3 p-4">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-16 w-full" />
            ))}
          </div>
        ) : error ? (
          <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
        ) : data.items.length === 0 ? (
          nothingAtAll ? (
            <EmptyState {...empty} />
          ) : (
            <EmptyState icon={SearchX} title={q ? `No results for “${q}”` : "Nothing here"} description={q ? "Try a different name or another status." : "No transitions have this status right now."} />
          )
        ) : (
          <ul>
            {data.items.map((c) => {
              const status = CASE_STATUS[c.status];
              return (
                <li key={c.id} className="relative flex flex-col gap-3 border-b px-4 py-3.5 transition-colors duration-150 last:border-0 hover:bg-accent/40 sm:flex-row sm:items-center sm:px-5">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <PersonAvatar name={c.employee.fullName} src={c.employee.avatarUrl} size="lg" />
                    <div className="min-w-0">
                      <Link href={caseHref(c.type, c.id)} className="block truncate text-sm font-medium after:absolute after:inset-0 hover:underline">
                        {c.employee.fullName}
                      </Link>
                      <p className="truncate text-xs text-muted-foreground">
                        {c.employee.jobTitle}
                        {c.employee.department ? ` · ${c.employee.department}` : ""}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {c.status === "ACTIVE" ? meta.verb(daysUntil(c.targetDate)) : `${meta.milestone} ${formatDate(c.targetDate)}`}
                        {c.readiness?.topIssue ? <span className={cn("font-medium", c.readiness.blockers ? "text-status-blocked" : "text-status-risk")}> · {c.readiness.topIssue}</span> : null}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 sm:w-80 sm:shrink-0">
                    {c.readiness ? (
                      <>
                        <div className="min-w-0 flex-1">
                          <div className="mb-1.5 flex items-baseline justify-between text-xs">
                            <span className="text-muted-foreground tabular-nums">
                              {c.completedTasks}/{c.totalTasks} tasks
                            </span>
                            <span className="font-semibold tabular-nums">{c.readiness.score}%</span>
                          </div>
                          <ReadinessBar score={c.readiness.score} status={c.readiness.status} label={`Readiness score for ${c.employee.fullName}`} />
                        </div>
                        <ReadinessBadge status={c.readiness.status} className="w-[6.5rem] justify-center" />
                      </>
                    ) : (
                      <>
                        <span className="flex-1 text-xs text-muted-foreground tabular-nums sm:text-right">{c.totalTasks} tasks</span>
                        <span className={cn("inline-flex h-6 items-center justify-center rounded-full px-2 text-xs font-medium whitespace-nowrap sm:min-w-[6.5rem]", status.className)}>{status.label}</span>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {data && pages > 1 ? (
        <nav aria-label="Pagination" className="mt-4 flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground tabular-nums">
            {(data.page - 1) * PAGE_SIZE + 1}–{Math.min(data.page * PAGE_SIZE, data.total)} of {data.total}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              <ChevronLeft aria-hidden />
              Previous
            </Button>
            <Button variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Next
              <ChevronRight aria-hidden />
            </Button>
          </div>
        </nav>
      ) : null}
    </>
  );
}
