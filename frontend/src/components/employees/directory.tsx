"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search, SearchX, UserPlus, Users, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/shared/page-header";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { useCan } from "@/lib/auth";
import { EMPLOYMENT_STATUS, useEmployeeOptions, WORK_MODE, type EmployeeListItem } from "@/lib/employees";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { EmploymentStatusBadge } from "./status-badge";

const PAGE_SIZE = 12;
type SortField = "fullName" | "department" | "joiningDate" | "status";
interface Page {
  items: EmployeeListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export function EmployeeDirectory() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const canCreate = useCan("employees:create");
  const options = useEmployeeOptions();

  // Filters live in the URL so a filtered view can be shared, bookmarked and restored with Back.
  const filters = {
    q: params.get("q") ?? "",
    departmentId: params.get("department") ?? "",
    status: params.get("status") ?? "",
    location: params.get("location") ?? "",
    sort: (params.get("sort") ?? "fullName") as SortField,
    order: params.get("order") === "desc" ? "desc" : "asc",
    page: Math.max(1, Number(params.get("page")) || 1),
  };
  const hasFilters = !!(filters.q || filters.departmentId || filters.status || filters.location);

  function update(changes: Record<string, string | number | null>) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === "") next.delete(k);
      else next.set(k, String(v));
    }
    if (!("page" in changes)) next.delete("page"); // any filter change returns to page 1
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  }

  // The search box is local state, written to the URL after a short pause.
  const [text, setText] = useState(filters.q);
  useEffect(() => {
    if (text.trim() === filters.q) return;
    const t = setTimeout(() => update({ q: text.trim() }), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the typed text should restart the timer
  }, [text]);

  const { data, error, isPending, isPlaceholderData, refetch } = useQuery({
    queryKey: ["employees", "list", filters],
    queryFn: ({ signal }) => api<Page>("/employees", { query: { ...filters, pageSize: PAGE_SIZE }, signal }),
    placeholderData: (prev) => prev,
  });
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  function sortBy(field: SortField) {
    update({ sort: field, order: filters.sort === field && filters.order === "asc" ? "desc" : "asc" });
  }
  const sortHeader = (field: SortField, label: string) => {
    const active = filters.sort === field;
    const Icon = !active ? ArrowUpDown : filters.order === "asc" ? ArrowUp : ArrowDown;
    return (
      <th scope="col" aria-sort={active ? (filters.order === "asc" ? "ascending" : "descending") : "none"} className="px-4 py-0 text-left font-medium">
        <button type="button" onClick={() => sortBy(field)} className={cn("-ml-2 flex h-10 items-center gap-1.5 rounded-md px-2 transition-colors duration-150 hover:text-foreground", active && "text-foreground")}>
          {label}
          <Icon className={cn("size-3.5", !active && "opacity-50")} aria-hidden />
        </button>
      </th>
    );
  };

  return (
    <>
      <PageHeader
        title="Employees"
        description={data ? `${data.total} ${data.total === 1 ? "person" : "people"}${hasFilters ? " match your filters" : " you have access to"}` : "Loading…"}
        actions={
          canCreate ? (
            <Button size="lg" nativeButton={false} render={<Link href="/employees/new" />}>
              <UserPlus aria-hidden />
              Add employee
            </Button>
          ) : null
        }
      />

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_repeat(3,11rem)_auto]">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            aria-label="Search by name, email, title or employee ID"
            placeholder="Search name, email, title or ID"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="h-10 w-full rounded-lg border border-input bg-transparent pr-3 pl-9 text-sm transition-colors duration-150 outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11 dark:bg-input/30"
          />
        </div>
        <NativeSelect aria-label="Filter by department" value={filters.departmentId} onChange={(e) => update({ department: e.target.value })}>
          <option value="">All departments</option>
          {options.data?.departments.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect aria-label="Filter by status" value={filters.status} onChange={(e) => update({ status: e.target.value })}>
          <option value="">All statuses</option>
          {Object.entries(EMPLOYMENT_STATUS).map(([value, meta]) => (
            <option key={value} value={value}>
              {meta.label}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect aria-label="Filter by location" value={filters.location} onChange={(e) => update({ location: e.target.value })}>
          <option value="">All locations</option>
          {options.data?.locations.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </NativeSelect>
        <Button
          variant="ghost"
          size="lg"
          className={cn("h-10", !hasFilters && "invisible")}
          onClick={() => {
            setText("");
            update({ q: null, department: null, status: null, location: null });
          }}
        >
          <X aria-hidden />
          Clear
        </Button>
      </div>

      {/* Sorting on small screens, where the table header is not shown. */}
      <div className="mb-3 md:hidden">
        <NativeSelect aria-label="Sort employees" value={`${filters.sort}:${filters.order}`} onChange={(e) => {
          const [sort, order] = e.target.value.split(":");
          update({ sort: sort ?? null, order: order ?? null });
        }}>
          <option value="fullName:asc">Sort: Name A–Z</option>
          <option value="fullName:desc">Sort: Name Z–A</option>
          <option value="joiningDate:desc">Sort: Newest joiners</option>
          <option value="joiningDate:asc">Sort: Longest tenure</option>
          <option value="department:asc">Sort: Department</option>
          <option value="status:asc">Sort: Status</option>
        </NativeSelect>
      </div>

      <div className={cn("panel overflow-hidden transition-opacity duration-150", isPlaceholderData && "opacity-60")} aria-busy={isPending || isPlaceholderData}>
        {isPending ? (
          <div className="space-y-3 p-4">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : error ? (
          <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
        ) : data.items.length === 0 ? (
          hasFilters ? (
            <EmptyState icon={SearchX} title="No employees match" description="Try a different search or remove a filter." />
          ) : (
            <EmptyState
              icon={Users}
              title="No employees yet"
              description="Add your first employee to start managing onboarding, moves and departures."
              action={
                canCreate ? (
                  <Button nativeButton={false} render={<Link href="/employees/new" />}>
                    <UserPlus aria-hidden />
                    Add employee
                  </Button>
                ) : undefined
              }
            />
          )
        ) : (
          <>
            {/* Desktop and tablet: table */}
            <table className="hidden w-full text-sm md:table">
              <thead className="border-b text-xs text-muted-foreground">
                <tr>
                  {sortHeader("fullName", "Employee")}
                  {sortHeader("department", "Department")}
                  <th scope="col" className="hidden px-4 text-left font-medium lg:table-cell">Manager</th>
                  <th scope="col" className="hidden px-4 text-left font-medium xl:table-cell">Location</th>
                  {sortHeader("joiningDate", "Joined")}
                  {sortHeader("status", "Status")}
                </tr>
              </thead>
              <tbody>
                {data.items.map((e) => (
                  <tr key={e.id} className="relative border-b transition-colors duration-150 last:border-0 hover:bg-accent/40">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <PersonAvatar name={e.fullName} src={e.avatarUrl} />
                        <div className="min-w-0">
                          {/* The link's ::after covers the row, so the whole row is clickable with one focus stop. */}
                          <Link href={`/employees/${e.id}`} className="block truncate font-medium after:absolute after:inset-0 hover:underline">
                            {e.fullName}
                          </Link>
                          <p className="truncate text-xs text-muted-foreground">
                            {e.jobTitle} · <span className="tabular-nums">{e.employeeCode}</span>
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{e.department?.name ?? "—"}</td>
                    <td className="hidden px-4 py-3 text-muted-foreground lg:table-cell">{e.manager?.fullName ?? "—"}</td>
                    <td className="hidden px-4 py-3 text-muted-foreground xl:table-cell">
                      {e.location} · {WORK_MODE[e.workMode]}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-muted-foreground tabular-nums">{formatDate(e.joiningDate)}</td>
                    <td className="px-4 py-3">
                      <EmploymentStatusBadge status={e.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Phones: list */}
            <ul className="md:hidden">
              {data.items.map((e) => (
                <li key={e.id} className="relative flex items-center gap-3 border-b px-4 py-3 last:border-0 active:bg-accent/40">
                  <PersonAvatar name={e.fullName} src={e.avatarUrl} size="lg" />
                  <div className="min-w-0 flex-1">
                    <Link href={`/employees/${e.id}`} className="block truncate text-sm font-medium after:absolute after:inset-0">
                      {e.fullName}
                    </Link>
                    <p className="truncate text-xs text-muted-foreground">{e.jobTitle}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {e.department?.name ?? "No department"} · {e.location}
                    </p>
                  </div>
                  <EmploymentStatusBadge status={e.status} />
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {data && data.total > 0 ? (
        <nav aria-label="Pagination" className="mt-4 flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground tabular-nums">
            {(data.page - 1) * PAGE_SIZE + 1}–{Math.min(data.page * PAGE_SIZE, data.total)} of {data.total}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" disabled={filters.page <= 1} onClick={() => update({ page: filters.page - 1 })}>
              <ChevronLeft aria-hidden />
              Previous
            </Button>
            <Button variant="outline" disabled={filters.page >= pages} onClick={() => update({ page: filters.page + 1 })}>
              Next
              <ChevronRight aria-hidden />
            </Button>
          </div>
        </nav>
      ) : null}
    </>
  );
}
