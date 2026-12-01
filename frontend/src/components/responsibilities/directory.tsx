"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, ChevronLeft, ChevronRight, ListChecks, Loader2, Pencil, Plus, Search, SearchX, Trash2, UserRoundX } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/shared/dialogs";
import { Field } from "@/components/shared/field";
import { PageHeader } from "@/components/shared/page-header";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useEmployeeOptions } from "@/lib/employees";
import { formatDate } from "@/lib/format";
import { TRANSITION } from "@/lib/labels";
import { destination, FREQUENCY, PRIORITY, type Priority, type Responsibility } from "@/lib/responsibilities";
import { caseHref, useCaseAction } from "@/lib/transitions";
import { cn } from "@/lib/utils";
import { HandoverCard } from "./handover";

const PAGE_SIZE = 15;
const chip = "inline-flex h-6 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap";
interface Page {
  items: Responsibility[];
  total: number;
  page: number;
  pageSize: number;
  canCreate: boolean;
}
const STATES = [
  ["all", "All"],
  ["no_successor", "No successor"],
  ["in_migration", "Being handed over"],
  ["unowned", "No owner"],
  ["needs_documentation", "Needs documentation"],
] as const;

export function ResponsibilityDirectory() {
  const options = useEmployeeOptions();
  const [text, setText] = useState("");
  const [filters, setFilters] = useState({ q: "", departmentId: "", priority: "", state: "all", page: 1 });
  const [editing, setEditing] = useState<{ r: Responsibility | null } | null>(null);
  const [deleting, setDeleting] = useState<Responsibility | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.q === text.trim() ? f : { ...f, q: text.trim(), page: 1 })), 250);
    return () => clearTimeout(t);
  }, [text]);
  const set = (patch: Partial<typeof filters>) => setFilters((f) => ({ ...f, page: 1, ...patch }));

  const { data, error, isPending, isPlaceholderData, refetch } = useQuery({
    queryKey: ["responsibilities", "list", filters],
    queryFn: ({ signal }) => api<Page>("/responsibilities", { query: { ...filters, pageSize: PAGE_SIZE }, signal }),
    placeholderData: (prev) => prev,
  });
  const remove = useCaseAction((id: string) => api(`/responsibilities/${id}`, { method: "DELETE" }), "Responsibility deleted.");
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const filtered = !!(filters.q || filters.departmentId || filters.priority || filters.state !== "all");
  const add = data?.canCreate ? (
    <Button size="lg" onClick={() => setEditing({ r: null })}>
      <Plus aria-hidden />
      Add responsibility
    </Button>
  ) : null;

  return (
    <>
      <PageHeader
        title="Responsibilities"
        description="Who owns what, and what happens to it when they move or leave."
        actions={
          <>
            <Button variant="outline" size="lg" nativeButton={false} render={<Link href="/responsibilities/migration" />}>
              <ArrowLeftRight aria-hidden />
              Migration workspace
            </Button>
            {add}
          </>
        }
      />

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_12rem_10rem_13rem]">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            aria-label="Search responsibilities or owners"
            placeholder="Search responsibilities or owners"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="h-10 w-full rounded-lg border border-input bg-transparent pr-3 pl-9 text-sm transition-colors duration-150 outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11 dark:bg-input/30"
          />
        </div>
        <NativeSelect aria-label="Filter by department" value={filters.departmentId} onChange={(e) => set({ departmentId: e.target.value })}>
          <option value="">All departments</option>
          {options.data?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="Filter by priority" value={filters.priority} onChange={(e) => set({ priority: e.target.value })}>
          <option value="">All priorities</option>
          {(Object.keys(PRIORITY) as Priority[]).map((p) => <option key={p} value={p}>{PRIORITY[p].label}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="Filter by state" value={filters.state} onChange={(e) => set({ state: e.target.value })}>
          {STATES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </NativeSelect>
      </div>

      <div className={cn("panel overflow-hidden transition-opacity duration-150", isPlaceholderData && "opacity-60")} aria-busy={isPending || isPlaceholderData}>
        {isPending ? (
          <div className="space-y-3 p-4">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-14 w-full" />)}</div>
        ) : error ? (
          <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
        ) : data.items.length === 0 ? (
          filtered ? (
            <EmptyState icon={SearchX} title="No responsibilities match" description="Try a different search or remove a filter." />
          ) : (
            <EmptyState icon={ListChecks} title="No responsibilities recorded" description="Record what people own, so it can be handed over properly when they move or leave." action={add ?? undefined} />
          )
        ) : (
          <ul>
            {data.items.map((r) => {
              const uncovered = !r.owner && !r.teamDepartment;
              return (
                <li key={r.id} className="flex flex-col gap-3 border-b px-4 py-3.5 last:border-0 sm:px-5 lg:flex-row lg:items-center">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
                      {r.name}
                      <span className={cn(chip, "h-5 px-1.5 text-[0.6875rem]", PRIORITY[r.priority].className)}>{PRIORITY[r.priority].label}</span>
                      {r.needsDocumentation && r.knowledgeItems === 0 ? <span className={cn(chip, "h-5 bg-status-risk/12 px-1.5 text-[0.6875rem] text-status-risk")}>Undocumented</span> : null}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {r.department?.name ?? "No department"} · {FREQUENCY[r.frequency] ?? r.frequency}
                      {r.associatedSystems.length ? ` · ${r.associatedSystems.join(", ")}` : ""}
                    </p>
                    {r.transition ? (
                      <Link href={caseHref(r.transition.type, r.transition.id)} className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-status-risk hover:underline">
                        <ArrowLeftRight className="size-3.5" aria-hidden />
                        {TRANSITION[r.transition.type].label} of {r.transition.employeeName} · {formatDate(r.transition.targetDate)} · going to {destination(r).toLowerCase() === "no successor" ? "nobody yet" : destination(r)}
                      </Link>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-3 lg:w-64 lg:shrink-0">
                    {r.owner ? (
                      <Link href={`/employees/${r.owner.id}`} className="flex min-w-0 flex-1 items-center gap-2.5 hover:underline">
                        <PersonAvatar name={r.owner.fullName} src={r.owner.avatarUrl} />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">{r.owner.fullName}</span>
                          <span className="block truncate text-xs text-muted-foreground">{r.owner.jobTitle}</span>
                        </span>
                      </Link>
                    ) : (
                      <span className={cn("flex min-w-0 flex-1 items-center gap-2 text-sm font-medium", uncovered ? "text-status-risk" : "")}>
                        {uncovered ? <UserRoundX className="size-4 shrink-0" aria-hidden /> : null}
                        {r.teamDepartment ? `${r.teamDepartment.name} team` : "No owner"}
                      </span>
                    )}
                    {r.can.edit ? (
                      <span className="flex shrink-0">
                        <Button variant="ghost" size="icon-lg" aria-label={`Edit ${r.name}`} onClick={() => setEditing({ r })}>
                          <Pencil aria-hidden />
                        </Button>
                        <Button variant="ghost" size="icon-lg" aria-label={`Delete ${r.name}`} onClick={() => setDeleting(r)}>
                          <Trash2 aria-hidden />
                        </Button>
                      </span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {data && data.total > PAGE_SIZE ? (
        <nav aria-label="Pagination" className="mt-4 flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground tabular-nums">
            {(data.page - 1) * PAGE_SIZE + 1}–{Math.min(data.page * PAGE_SIZE, data.total)} of {data.total}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" disabled={filters.page <= 1} onClick={() => setFilters((f) => ({ ...f, page: f.page - 1 }))}>
              <ChevronLeft aria-hidden />
              Previous
            </Button>
            <Button variant="outline" disabled={filters.page >= pages} onClick={() => setFilters((f) => ({ ...f, page: f.page + 1 }))}>
              Next
              <ChevronRight aria-hidden />
            </Button>
          </div>
        </nav>
      ) : null}

      <ResponsibilityDialog state={editing} onClose={() => setEditing(null)} />
      <ConfirmDialog open={!!deleting} onClose={() => setDeleting(null)} title={`Delete “${deleting?.name}”?`} description="This removes the record. If someone still does this work, edit or reassign it instead." confirmLabel="Delete" destructive pending={remove.isPending} onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null), onError: () => setDeleting(null) })} />
    </>
  );
}

const list = (text: string) => [...new Set(text.split(",").map((s) => s.trim()).filter(Boolean))];

function ResponsibilityDialog({ state, onClose }: { state: { r: Responsibility | null } | null; onClose: () => void }) {
  const options = useEmployeeOptions();
  const blank = { name: "", description: "", ownerId: "", departmentId: "", priority: "MEDIUM", frequency: "AD_HOC", projects: "", systems: "", documentationUrl: "", needsDocumentation: false };
  const [v, setV] = useState(blank);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<typeof state>(null);
  if (state && state !== shown) {
    setShown(state);
    const r = state.r;
    setV(r ? { name: r.name, description: r.description ?? "", ownerId: r.owner?.id ?? "", departmentId: r.department?.id ?? "", priority: r.priority, frequency: r.frequency, projects: r.associatedProjects.join(", "), systems: r.associatedSystems.join(", "), documentationUrl: r.documentationUrl ?? "", needsDocumentation: r.needsDocumentation } : blank);
    setErrors({});
  }
  const editing = shown?.r ?? null;
  const save = useCaseAction(
    () => {
      const { projects, systems, ...rest } = v;
      return api(editing ? `/responsibilities/${editing.id}` : "/responsibilities", { method: editing ? "PUT" : "POST", body: { ...rest, associatedProjects: list(projects), associatedSystems: list(systems) } });
    },
    editing ? "Responsibility updated." : "Responsibility added.",
  );
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (v.name.trim().length < 3) found.name = "Give the responsibility a name.";
    setErrors(found);
    if (!Object.keys(found).length) save.mutate(undefined, { onSuccess: onClose, onError: (err) => err instanceof ApiError && err.fields && setErrors(err.fields) });
  }
  const inHandover = !!editing?.transition;

  return (
    <Dialog open={!!state} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit responsibility" : "Add responsibility"}</DialogTitle>
            <DialogDescription>Something a person is relied on to do, that would need a new owner if they moved or left.</DialogDescription>
          </DialogHeader>
          <Field label="Name" required error={errors.name}>
            <Input className="h-10" autoFocus maxLength={120} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
          </Field>
          <Field label="Description" error={errors.description}>
            <Textarea rows={2} maxLength={1000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Owner" error={errors.ownerId} hint={inHandover ? "Being handed over — the owner changes when the handover is validated." : undefined}>
              <NativeSelect value={v.ownerId} disabled={inHandover} onChange={(e) => setV({ ...v, ownerId: e.target.value })}>
                <option value="">No owner</option>
                {options.data?.people.map((p) => <option key={p.id} value={p.id}>{p.fullName} — {p.jobTitle}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Department" error={errors.departmentId}>
              <NativeSelect value={v.departmentId} onChange={(e) => setV({ ...v, departmentId: e.target.value })}>
                <option value="">No department</option>
                {options.data?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Priority" required>
              <NativeSelect value={v.priority} onChange={(e) => setV({ ...v, priority: e.target.value })}>
                {(Object.keys(PRIORITY) as Priority[]).reverse().map((p) => <option key={p} value={p}>{PRIORITY[p].label}</option>)}
              </NativeSelect>
            </Field>
            <Field label="How often" required>
              <NativeSelect value={v.frequency} onChange={(e) => setV({ ...v, frequency: e.target.value })}>
                {Object.entries(FREQUENCY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Systems involved" hint="Separate with commas.">
              <Input className="h-10" value={v.systems} onChange={(e) => setV({ ...v, systems: e.target.value })} />
            </Field>
            <Field label="Projects" hint="Separate with commas.">
              <Input className="h-10" value={v.projects} onChange={(e) => setV({ ...v, projects: e.target.value })} />
            </Field>
          </div>
          <Field label="Link to documentation" error={errors.documentationUrl}>
            <Input className="h-10" type="url" inputMode="url" placeholder="https://" value={v.documentationUrl} onChange={(e) => setV({ ...v, documentationUrl: e.target.value })} />
          </Field>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
            <input type="checkbox" className="size-4 accent-primary" checked={v.needsDocumentation} onChange={(e) => setV({ ...v, needsDocumentation: e.target.checked })} />
            <span>
              <span className="font-medium">Needs documentation</span>
              <span className="text-muted-foreground"> — how this is done is not written down</span>
            </span>
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {editing ? "Save changes" : "Add responsibility"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Migration workspace ──

interface Group {
  transition: { id: string; type: "ONBOARDING" | "INTERNAL" | "OFFBOARDING"; targetDate: string; employeeName: string; status: string };
  items: Responsibility[];
}

export function MigrationWorkspace() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["responsibilities", "migration"], queryFn: () => api<Group[]>("/responsibilities/migration") });
  const all = data?.flatMap((g) => g.items) ?? [];
  const counts = [
    ["Moving", all.length, false],
    ["No plan yet", all.filter((r) => r.transferPlan === "UNDECIDED").length, true],
    ["Waiting for handover", all.filter((r) => r.transferPlan !== "UNDECIDED" && r.handoverStatus !== "HANDED_OVER").length, false],
    ["Waiting for validation", all.filter((r) => r.handoverStatus === "HANDED_OVER" && r.validationStatus !== "VALIDATED").length, false],
    ["Validated", all.filter((r) => r.validationStatus === "VALIDATED").length, false],
  ] as const;

  return (
    <>
      <Link href="/responsibilities" className="mb-4 flex w-fit items-center gap-1.5 rounded-md text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground">
        <ChevronLeft className="size-4" aria-hidden />
        Responsibilities
      </Link>
      <PageHeader title="Responsibility migration" description="Every responsibility currently moving from one person to another, grouped by the transition that is moving it." />
      {isPending ? (
        <div className="flex flex-col gap-5">
          <Skeleton className="h-20 rounded-2xl" />
          <Skeleton className="h-72 rounded-2xl" />
        </div>
      ) : error ? (
        <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>
      ) : data.length === 0 ? (
        <div className="panel">
          <EmptyState icon={ArrowLeftRight} title="Nothing is being handed over" description="When someone with recorded responsibilities moves or leaves, their handovers appear here." />
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <dl className="panel grid grid-cols-2 sm:grid-cols-5">
            {counts.map(([label, value, warn], i) => (
              <div key={label} className={cn("p-4", i > 0 && "sm:border-l", i % 2 === 1 && "border-l sm:border-l", i >= 2 && "border-t sm:border-t-0")}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className={cn("mt-0.5 text-2xl font-semibold tabular-nums", warn && value > 0 && "text-status-risk")}>{value}</dd>
              </div>
            ))}
          </dl>
          {data.map((g) => {
            const meta = TRANSITION[g.transition.type];
            return (
              <section key={g.transition.id} className="panel p-5">
                <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="flex items-center gap-2 text-sm font-semibold">
                      <meta.icon className="size-4 text-muted-foreground" aria-hidden />
                      <Link href={caseHref(g.transition.type, g.transition.id)} className="hover:underline">
                        {g.transition.employeeName}
                      </Link>
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      {meta.label} · {meta.milestone.toLowerCase()} {formatDate(g.transition.targetDate)}
                      {g.transition.status !== "ACTIVE" ? " · not active yet" : ""}
                    </p>
                  </div>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {g.items.filter((r) => r.validationStatus === "VALIDATED").length} of {g.items.length} validated
                  </span>
                </header>
                <ul className="grid grid-cols-1 gap-3 *:min-w-0 xl:grid-cols-2">
                  {g.items.map((r) => (
                    <HandoverCard key={r.id} r={r} showFrom />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
