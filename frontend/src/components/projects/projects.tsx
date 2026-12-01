"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, FolderKanban, Loader2, Pencil, Plus, Trash2, TriangleAlert, UserPlus } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ConfirmDialog } from "@/components/shared/dialogs";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { isoDay, useTimeAction } from "@/lib/time";
import { PROJECT_STATUS, h, type Allocation, type ProjectDetail, type ProjectListItem, type ProjectStatus } from "@/lib/timesheets";
import { cn } from "@/lib/utils";

const fieldsOf = (err: unknown) => (err instanceof ApiError ? (err.fields ?? {}) : {});
const todayIso = () => new Date().toISOString().slice(0, 10);

function ProjectStatusPill({ status }: { status: ProjectStatus }) {
  const meta = PROJECT_STATUS[status];
  return <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap", meta.className)}>{meta.label}</span>;
}

// ── Directory ──

export function Projects() {
  const router = useRouter();
  const [status, setStatus] = useState("");
  const [creating, setCreating] = useState(false);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["projects", "list", status], queryFn: () => api<{ canCreate: boolean; items: ProjectListItem[] }>("/projects", { query: { status } }), placeholderData: keepPreviousData });
  return (
    <>
      <PageHeader
        title="Projects"
        description="What people are planned to work on. Time is logged against these in timesheets."
        actions={data?.canCreate ? <Button onClick={() => setCreating(true)}><Plus aria-hidden />New project</Button> : null}
      />
      <div className="mb-4 w-full sm:w-48">
        <NativeSelect aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any status</option>
          <option value="ACTIVE">Active</option>
          <option value="ON_HOLD">On hold</option>
          <option value="CLOSED">Closed</option>
        </NativeSelect>
      </div>
      {isPending ? <Skeleton className="h-64 rounded-2xl" /> : error ? <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div> : data.items.length === 0 ? (
        <div className="panel"><EmptyState icon={FolderKanban} title="No projects here" description={data.canCreate ? "Create a project, then plan people on it so they can log time." : "Projects you are planned on appear here."} action={data.canCreate ? <Button variant="outline" onClick={() => setCreating(true)}>New project</Button> : undefined} /></div>
      ) : (
        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.items.map((p) => (
            <li key={p.id}>
              <Link href={`/projects/${p.id}`} className="panel flex h-full flex-col gap-3 p-5 transition-colors duration-150 hover:border-primary/40">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold">{p.name}</p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">{p.code} · {p.client ?? "Internal"}</p>
                  </div>
                  <ProjectStatusPill status={p.status} />
                </div>
                <dl className="mt-auto grid grid-cols-3 gap-3 text-xs">
                  <div><dt className="text-muted-foreground">People</dt><dd className="mt-0.5 text-sm font-semibold tabular-nums">{p.openToAll ? "Everyone" : p.people}</dd></div>
                  <div><dt className="text-muted-foreground">Planned</dt><dd className="mt-0.5 text-sm font-semibold tabular-nums">{p.openToAll ? "—" : `${p.fte} FTE`}</dd></div>
                  <div><dt className="text-muted-foreground">Logged</dt><dd className="mt-0.5 text-sm font-semibold tabular-nums">{h(p.loggedMinutes)}</dd></div>
                </dl>
                <p className="text-xs text-muted-foreground">{p.billable ? "Billable" : "Not billable"}{p.manager ? ` · led by ${p.manager.name}` : ""}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <ProjectDialog open={creating} onClose={() => setCreating(false)} onSaved={(p) => router.push(`/projects/${p.id}`)} />
    </>
  );
}

// ── Create / edit ──

interface ProjectForm { name: string; code: string; client: string; description: string; billable: boolean; openToAll: boolean; status: ProjectStatus; startDate: string; endDate: string }
const toForm = (p?: ProjectDetail): ProjectForm => ({ name: p?.name ?? "", code: p?.code ?? "", client: p?.client ?? "", description: p?.description ?? "", billable: p?.billable ?? true, openToAll: p?.openToAll ?? false, status: p?.status ?? "ACTIVE", startDate: p ? isoDay(p.startDate) : todayIso(), endDate: p?.endDate ? isoDay(p.endDate) : "" });

function ProjectDialog({ open, onClose, project, onSaved }: { open: boolean; onClose: () => void; project?: ProjectDetail; onSaved?: (p: ProjectDetail) => void }) {
  const [form, setForm] = useState<ProjectForm>(toForm(project));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) { setForm(toForm(project)); setErrors({}); }
  }
  const save = useTimeAction(() => api<ProjectDetail>(project ? `/projects/${project.id}` : "/projects", { method: project ? "PUT" : "POST", body: { ...form, managerId: project?.manager?.id ?? null } }), project ? "Project updated." : "Project created.");
  const set = (patch: Partial<ProjectForm>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: (p) => { onClose(); onSaved?.(p); }, onError: (err) => setErrors(fieldsOf(err)) }); }}>
          <DialogHeader>
            <DialogTitle>{project ? "Edit project" : "New project"}</DialogTitle>
            <DialogDescription>{project ? "Time already logged keeps the billable setting it was logged with." : "You become the project manager and can plan people on it next."}</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_8rem]">
            <Field label="Name" required error={errors.name}><Input className="h-10" maxLength={80} value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
            <Field label="Code" required error={errors.code}><Input className="h-10 uppercase" maxLength={12} value={form.code} onChange={(e) => set({ code: e.target.value })} /></Field>
          </div>
          <Field label="Client" hint="Leave empty for internal work." error={errors.client}><Input className="h-10" maxLength={80} value={form.client} onChange={(e) => set({ client: e.target.value })} /></Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Starts" required error={errors.startDate}><Input type="date" className="h-10" value={form.startDate} onChange={(e) => set({ startDate: e.target.value })} /></Field>
            <Field label="Ends" error={errors.endDate}><Input type="date" className="h-10" min={form.startDate} value={form.endDate} onChange={(e) => set({ endDate: e.target.value })} /></Field>
            <Field label="Status">
              <NativeSelect value={form.status} onChange={(e) => set({ status: e.target.value as ProjectStatus })}>
                <option value="ACTIVE">Active</option>
                <option value="ON_HOLD">On hold</option>
                <option value="CLOSED">Closed</option>
              </NativeSelect>
            </Field>
          </div>
          <Field label="Description" error={errors.description}><Textarea rows={2} maxLength={500} value={form.description} onChange={(e) => set({ description: e.target.value })} /></Field>
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={form.billable} onChange={(e) => set({ billable: e.target.checked })} />Time on this project is billable</label>
            <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={form.openToAll} onChange={(e) => set({ openToAll: e.target.checked })} />Anyone can log time here without being planned on it</label>
          </div>
          {save.error && !Object.keys(errors).length ? <p role="alert" className="text-sm text-destructive">{errorMessage(save.error)}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}{project ? "Save" : "Create project"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Detail ──

export function Project() {
  const { id } = useParams<{ id: string }>();
  const { data: p, error, isPending, refetch } = useQuery({ queryKey: ["projects", "detail", id], queryFn: () => api<ProjectDetail>(`/projects/${id}`) });
  const [editing, setEditing] = useState(false);
  const [planning, setPlanning] = useState<Allocation | "new" | null>(null);
  const [removing, setRemoving] = useState<Allocation | null>(null);
  const remove = useTimeAction((allocationId: string) => api(`/projects/${id}/allocations/${allocationId}`, { method: "DELETE" }), "Removed from the project.");
  const back = <Link href="/projects" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" aria-hidden />Projects</Link>;

  if (isPending) return <>{back}<Skeleton className="h-64 rounded-2xl" /></>;
  if (error) return <>{back}<div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;
  const current = p.allocations.filter((a) => a.current);
  const other = p.allocations.filter((a) => !a.current);
  const row = (a: Allocation) => (
    <li key={a.id} className="flex flex-col gap-3 px-5 py-3.5 sm:flex-row sm:items-center">
      <PersonAvatar name={a.employee.name} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{a.employee.name}{a.role ? <span className="ml-2 text-xs font-normal text-muted-foreground">{a.role}</span> : null}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{formatDate(a.startDate)} {a.endDate ? `to ${formatDate(a.endDate)}` : "onwards"} · {h(a.loggedMinutes)} logged</p>
        {a.totalPercent !== null && a.totalPercent > 100 ? <p className="mt-1 flex items-center gap-1.5 text-xs text-status-risk"><TriangleAlert className="size-3.5" aria-hidden />Planned at {a.totalPercent}% across all projects</p> : null}
        {a.leavingOn ? <p className="mt-1 flex items-center gap-1.5 text-xs text-status-risk"><TriangleAlert className="size-3.5" aria-hidden />Leaves on {formatDate(a.leavingOn)}; this allocation runs past it</p> : null}
      </div>
      <p className="text-lg font-semibold tabular-nums">{a.percent}%</p>
      {p.canEdit ? (
        <div className="flex gap-1">
          <Button size="icon-sm" variant="ghost" aria-label={`Change ${a.employee.name}'s allocation`} onClick={() => setPlanning(a)}><Pencil aria-hidden /></Button>
          <Button size="icon-sm" variant="ghost" aria-label={`Remove ${a.employee.name}`} onClick={() => setRemoving(a)}><Trash2 aria-hidden /></Button>
        </div>
      ) : null}
    </li>
  );

  return (
    <>
      {back}
      <PageHeader
        title={p.name}
        description={<>{p.code} · {p.client ?? "Internal"} · {p.billable ? "billable" : "not billable"}{p.manager ? ` · led by ${p.manager.name}` : ""}</>}
        actions={<><ProjectStatusPill status={p.status} />{p.canEdit ? <Button variant="outline" onClick={() => setEditing(true)}><Pencil aria-hidden />Edit</Button> : null}</>}
      />
      <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-3">
        <Panel
          title={p.canEdit || current.length !== 1 ? "People on this project" : "Your allocation"}
          description={p.openToAll ? "Anyone can log time here, planned or not" : "A share of each person's working time"}
          className="lg:col-span-2"
          bodyClassName="px-0 pb-0"
          action={p.canEdit ? <Button size="sm" variant="outline" onClick={() => setPlanning("new")}><UserPlus aria-hidden />Add person</Button> : null}
        >
          {current.length ? <ul className="divide-y">{current.map(row)}</ul> : <p className="px-5 pb-5 text-sm text-muted-foreground">{p.openToAll ? "Nobody is specifically planned on this project." : "Nobody is planned on this project right now."}</p>}
          {other.length ? (
            <>
              <h3 className="border-t px-5 pt-4 pb-1 text-xs font-semibold text-muted-foreground">Upcoming and past</h3>
              <ul className="divide-y">{other.map(row)}</ul>
            </>
          ) : null}
        </Panel>
        <Panel title="About">
          <dl className="grid grid-cols-2 gap-4 text-sm">
            <div><dt className="text-xs text-muted-foreground">Starts</dt><dd className="mt-0.5">{formatDate(p.startDate)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Ends</dt><dd className="mt-0.5">{p.endDate ? formatDate(p.endDate) : "Open-ended"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Planned now</dt><dd className="mt-0.5 tabular-nums">{Math.round(current.reduce((n, a) => n + a.percent, 0)) / 100} FTE</dd></div>
            <div><dt className="text-xs text-muted-foreground">Time logged</dt><dd className="mt-0.5 tabular-nums">{h(p.loggedMinutes)}</dd></div>
          </dl>
          {p.description ? <p className="mt-4 text-sm text-muted-foreground">{p.description}</p> : null}
        </Panel>
      </div>
      <ProjectDialog open={editing} onClose={() => setEditing(false)} project={p} />
      <AllocationDialog projectId={id} value={planning} onClose={() => setPlanning(null)} />
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} title={`Remove ${removing?.employee.name} from ${p.name}?`} description="Time they already logged stays. To end their work on a date, change the allocation's end date instead." confirmLabel="Remove" destructive pending={remove.isPending} onConfirm={() => remove.mutate(removing!.id, { onSuccess: () => setRemoving(null) })} />
    </>
  );
}

/** A person who can be planned on a project. Staffing crosses teams, so this lookup is wider than the employee directory. */
interface Found { id: string; fullName: string; jobTitle: string }

function AllocationDialog({ projectId, value, onClose }: { projectId: string; value: Allocation | "new" | null; onClose: () => void }) {
  const existing = value && value !== "new" ? value : null;
  const blank = { percent: "50", role: "", startDate: todayIso(), endDate: "" };
  const [form, setForm] = useState(blank);
  const [person, setPerson] = useState<Found | null>(null);
  const [q, setQ] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<typeof value>(null);
  if (value !== shown) {
    setShown(value);
    if (value) {
      setForm(existing ? { percent: String(existing.percent), role: existing.role ?? "", startDate: isoDay(existing.startDate), endDate: existing.endDate ? isoDay(existing.endDate) : "" } : blank);
      setPerson(existing ? { id: existing.employee.id, fullName: existing.employee.name, jobTitle: existing.employee.jobTitle } : null);
      setQ("");
      setErrors({});
    }
  }
  const search = useQuery({ queryKey: ["projects", "people", q], queryFn: () => api<{ items: Found[] }>("/projects/people", { query: { q: q.trim() } }), enabled: !!value && !person && q.trim().length >= 2 });
  const save = useTimeAction(
    () => api<ProjectDetail>(existing ? `/projects/${projectId}/allocations/${existing.id}` : `/projects/${projectId}/allocations`, { method: existing ? "PUT" : "POST", body: { employeeId: person?.id ?? "", percent: Number(form.percent), role: form.role, startDate: form.startDate, endDate: form.endDate } }),
    (p) => {
      const a = p.allocations.find((x) => x.employee.id === person?.id);
      return a?.totalPercent && a.totalPercent > 100 ? `Saved. ${a.employee.name} is now planned at ${a.totalPercent}% across projects.` : "Saved.";
    },
  );
  const set = (patch: Partial<typeof form>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  return (
    <Dialog open={!!value} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass sm:max-w-md">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (!person) return setErrors({ employeeId: "Choose a person." }); save.mutate(undefined, { onSuccess: onClose, onError: (err) => setErrors(fieldsOf(err)) }); }}>
          <DialogHeader>
            <DialogTitle>{existing ? `Change ${existing.employee.name}'s allocation` : "Add a person"}</DialogTitle>
            <DialogDescription>They can log time on this project between these dates.</DialogDescription>
          </DialogHeader>
          {existing ? null : person ? (
            <div className="flex items-center justify-between gap-3 rounded-xl bg-muted/50 px-3.5 py-2.5">
              <div className="min-w-0"><p className="truncate text-sm font-medium">{person.fullName}</p><p className="truncate text-xs text-muted-foreground">{person.jobTitle}</p></div>
              <Button type="button" size="sm" variant="ghost" onClick={() => setPerson(null)}>Change</Button>
            </div>
          ) : (
            <div>
              <Field label="Person" required error={errors.employeeId}><Input className="h-10" placeholder="Search by name" autoFocus value={q} onChange={(e) => { setQ(e.target.value); setErrors({}); }} /></Field>
              {search.data?.items.length ? (
                <ul className="mt-2 divide-y rounded-xl border">
                  {search.data.items.map((e) => <li key={e.id}><button type="button" className="flex w-full flex-col px-3 py-2 text-left text-sm hover:bg-accent/70" onClick={() => setPerson(e)}><span className="font-medium">{e.fullName}</span><span className="text-xs text-muted-foreground">{e.jobTitle}</span></button></li>)}
                </ul>
              ) : q.trim().length >= 2 && search.data ? <p className="mt-2 text-sm text-muted-foreground">Nobody matches “{q}”.</p> : null}
            </div>
          )}
          {person && errors.employeeId ? <p role="alert" className="text-xs text-destructive">{errors.employeeId}</p> : null}
          <div className="grid grid-cols-2 gap-4">
            <Field label="Share of their time, %" required error={errors.percent}><Input className="h-10" type="number" min={5} max={100} step={5} value={form.percent} onChange={(e) => set({ percent: e.target.value })} /></Field>
            <Field label="Role on the project" error={errors.role}><Input className="h-10" maxLength={60} value={form.role} onChange={(e) => set({ role: e.target.value })} /></Field>
            <Field label="From" required error={errors.startDate}><Input type="date" className="h-10" value={form.startDate} onChange={(e) => set({ startDate: e.target.value })} /></Field>
            <Field label="Until" error={errors.endDate} hint="Empty = open-ended"><Input type="date" className="h-10" min={form.startDate} value={form.endDate} onChange={(e) => set({ endDate: e.target.value })} /></Field>
          </div>
          {save.error && !Object.keys(errors).length ? <p role="alert" className="text-sm text-destructive">{errorMessage(save.error)}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
