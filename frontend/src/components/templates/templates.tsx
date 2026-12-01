"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowUp, CircleAlert, Copy, LayoutTemplate, Link2, Loader2, Plus, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { useAiStatus } from "@/components/ai/assistant";
import { ConfirmDialog } from "@/components/shared/dialogs";
import { Field } from "@/components/shared/field";
import { PageHeader } from "@/components/shared/page-header";
import { RequirePermission } from "@/components/shared/require-permission";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useCan } from "@/lib/auth";
import { useEmployeeOptions } from "@/lib/employees";
import { timeAgo } from "@/lib/format";
import { TRANSITION, type TransitionType } from "@/lib/labels";
import { GATE, OWNER_ROLE, OWNER_ROLES, type OwnerRole, type TaskGate } from "@/lib/transitions";
import { cn } from "@/lib/utils";
import { SuggestTasks } from "./suggest-tasks";

interface TemplateSummary {
  id: string;
  name: string;
  description: string | null;
  transitionType: TransitionType;
  isActive: boolean;
  updatedAt: string;
  department: string | null;
  taskCount: number;
  criticalCount: number;
  ownerRoles: OwnerRole[];
  usedBy: number;
}

interface TemplateTask {
  key: string;
  title: string;
  description: string | null;
  ownerRole: OwnerRole;
  dueOffsetDays: number;
  priority: string;
  isCritical: boolean;
  requiresEvidence: boolean;
  requiresApproval: boolean;
  gate: TaskGate;
  dependsOn: string[];
}

interface TemplateDetail {
  id: string;
  name: string;
  description: string | null;
  transitionType: TransitionType;
  departmentId: string | null;
  isActive: boolean;
  usedBy: number;
  tasks: TemplateTask[];
}

const chip = "inline-flex h-6 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap";
const TYPES: TransitionType[] = ["ONBOARDING", "INTERNAL", "OFFBOARDING"];

// ── Directory ──

export function TemplateDirectory() {
  const canManage = useCan("templates:manage");
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["templates", "all"], queryFn: () => api<TemplateSummary[]>("/templates") });
  const newButton = canManage ? (
    <Button size="lg" nativeButton={false} render={<Link href="/templates/new" />}>
      <Plus aria-hidden />
      New template
    </Button>
  ) : null;

  return (
    <RequirePermission permission="transitions:create">
      <PageHeader title="Workflow templates" description="Reusable task lists that generate the workflow for each transition." actions={newButton} />
      {isPending ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-40 rounded-2xl" />)}
        </div>
      ) : error ? (
        <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>
      ) : data.length === 0 ? (
        <div className="panel"><EmptyState icon={LayoutTemplate} title="No templates yet" description="Create a template to generate onboarding, internal move or offboarding workflows." action={newButton ?? undefined} /></div>
      ) : (
        TYPES.filter((type) => data.some((t) => t.transitionType === type)).map((type) => {
          const meta = TRANSITION[type];
          return (
            <section key={type} className="mb-8">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
                <meta.icon className="size-4 text-muted-foreground" aria-hidden />
                {meta.label}
              </h2>
              <ul className="grid grid-cols-1 gap-4 *:min-w-0 md:grid-cols-2">
                {data.filter((t) => t.transitionType === type).map((t) => (
                  <li key={t.id} className="panel relative flex flex-col p-5 transition-colors duration-150 hover:bg-accent/30">
                    <div className="flex items-start justify-between gap-3">
                      <Link href={`/templates/${t.id}`} className="text-sm font-semibold after:absolute after:inset-0 hover:underline">
                        {t.name}
                      </Link>
                      <span className={cn(chip, t.isActive ? "bg-status-ready/12 text-status-ready" : "bg-muted text-muted-foreground")}>{t.isActive ? "Active" : "Inactive"}</span>
                    </div>
                    {t.description ? <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{t.description}</p> : null}
                    <p className="mt-3 text-xs text-muted-foreground">
                      {t.taskCount} tasks · {t.criticalCount} critical{t.department ? ` · ${t.department} only` : ""}
                    </p>
                    <ul className="mt-2 flex flex-wrap gap-1.5">
                      {t.ownerRoles.map((r) => <li key={r} className={cn(chip, "bg-muted text-muted-foreground")}>{OWNER_ROLE[r]}</li>)}
                    </ul>
                    <p className="mt-auto pt-3 text-xs text-muted-foreground">
                      Used by {t.usedBy} workflow{t.usedBy === 1 ? "" : "s"} · updated {timeAgo(t.updatedAt)}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </RequirePermission>
  );
}

// ── Editor ──

const blankTask = (): TemplateTask => ({ key: crypto.randomUUID(), title: "", description: null, ownerRole: "HR", dueOffsetDays: 0, priority: "MEDIUM", isCritical: false, requiresEvidence: false, requiresApproval: false, gate: "NONE", dependsOn: [] });
const blank: Omit<TemplateDetail, "id" | "usedBy"> = { name: "", description: null, transitionType: "ONBOARDING", departmentId: null, isActive: true, tasks: [] };

export function TemplateEditorPage() {
  const { id } = useParams<{ id: string }>();
  const isNew = id === "new";
  // Fetched once per visit: a background refresh must never replace a form someone is editing.
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["templates", "detail", id], queryFn: () => api<TemplateDetail>(`/templates/${id}`), enabled: !isNew, staleTime: Infinity, refetchOnWindowFocus: false });
  // Bumped after a successful save, which is the one moment the form should reload from the server.
  const [version, setVersion] = useState(0);

  return (
    <RequirePermission permission="transitions:create">
      <div className="mx-auto max-w-4xl">
        <Link href="/templates" className="mb-4 flex w-fit items-center gap-1.5 rounded-md text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden />
          Workflow templates
        </Link>
        {isNew ? (
          <TemplateEditor initial={{ ...blank, tasks: [blankTask()] }} />
        ) : isPending ? (
          <Skeleton className="h-[36rem] w-full rounded-2xl" />
        ) : error ? (
          <div className="panel">
            {error instanceof ApiError && error.status === 404 ? <EmptyState icon={LayoutTemplate} title="Template not found" description="It may have been deleted." /> : <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />}
          </div>
        ) : (
          <TemplateEditor key={`${data.id}:${version}`} initial={data} existing={data} onSaved={() => setVersion((v) => v + 1)} />
        )}
      </div>
    </RequirePermission>
  );
}

function TemplateEditor({ initial, existing, onSaved }: { initial: Omit<TemplateDetail, "id" | "usedBy">; existing?: TemplateDetail; onSaved?: () => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const canManage = useCan("templates:manage");
  const options = useEmployeeOptions();
  const [t, setT] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const ai = useAiStatus();
  const dirty = JSON.stringify(t) !== JSON.stringify(initial);
  const milestone = TRANSITION[t.transitionType].milestone.toLowerCase();

  const setTask = (key: string, patch: Partial<TemplateTask>) => setT((x) => ({ ...x, tasks: x.tasks.map((k) => (k.key === key ? { ...k, ...patch } : k)) }));
  const move = (i: number, by: number) =>
    setT((x) => {
      const tasks = [...x.tasks];
      const [item] = tasks.splice(i, 1);
      tasks.splice(i + by, 0, item!);
      return { ...x, tasks };
    });
  const removeTask = (key: string) => setT((x) => ({ ...x, tasks: x.tasks.filter((k) => k.key !== key).map((k) => ({ ...k, dependsOn: k.dependsOn.filter((d) => d !== key) })) }));

  const invalidate = () => qc.invalidateQueries({ queryKey: ["templates"] });
  const save = useMutation({
    mutationFn: () => api<{ id: string }>(existing ? `/templates/${existing.id}` : "/templates", { method: existing ? "PUT" : "POST", body: t }),
    onSuccess: async ({ id }) => {
      await invalidate();
      toast.success(existing ? "Template saved. Existing workflows are not changed." : "Template created.");
      if (!existing) router.push(`/templates/${id}`);
      else onSaved?.(); // the refreshed template is loaded by now
    },
    onError: (err) => setFormError(errorMessage(err)),
  });
  const duplicate = useMutation({
    mutationFn: () => api<{ id: string }>("/templates", { method: "POST", body: { ...t, name: `${t.name} (copy)`.slice(0, 80), isActive: false } }),
    onSuccess: async ({ id }) => {
      await invalidate();
      toast.success("Copy created as inactive.");
      router.push(`/templates/${id}`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api(`/templates/${existing!.id}`, { method: "DELETE" }),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: ["templates", "detail", existing!.id] });
      await invalidate();
      toast.success("Template deleted.");
      router.push("/templates");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (t.name.trim().length < 3) found.name = "Give the template a name.";
    if (!t.tasks.length) found.tasks = "Add at least one task.";
    for (const k of t.tasks) if (k.title.trim().length < 3) found[`task:${k.key}`] = "Give the task a title.";
    setErrors(found);
    setFormError(Object.keys(found).length ? "Fix the highlighted fields before saving." : null);
    if (!Object.keys(found).length) save.mutate();
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5">
      <PageHeader
        title={existing ? existing.name : "New template"}
        description={existing ? `Used by ${existing.usedBy} workflow${existing.usedBy === 1 ? "" : "s"}. Edits apply to workflows created from now on.` : "Define the tasks, owners, timing and dependencies."}
        actions={
          existing && canManage ? (
            <>
              <Button type="button" variant="outline" size="lg" disabled={duplicate.isPending || dirty} title={dirty ? "Save your changes first" : undefined} onClick={() => duplicate.mutate()}>
                <Copy aria-hidden />
                Duplicate
              </Button>
              <Button type="button" variant="destructive" size="lg" onClick={() => setConfirmDelete(true)}>
                <Trash2 aria-hidden />
                Delete
              </Button>
            </>
          ) : null
        }
      />
      {!canManage ? <p className="rounded-xl bg-muted/60 px-4 py-3 text-sm text-muted-foreground">You can view this template. Only People Operations can change it.</p> : null}
      {formError ? (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {formError}
        </p>
      ) : null}

      <fieldset disabled={!canManage} className="panel grid grid-cols-1 gap-x-5 gap-y-4 p-5 sm:grid-cols-2">
        <legend className="sr-only">Template details</legend>
        <Field label="Name" required error={errors.name} className="sm:col-span-2">
          <Input className="h-10" maxLength={80} value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} />
        </Field>
        <Field label="Description" className="sm:col-span-2">
          <Textarea rows={2} maxLength={400} value={t.description ?? ""} onChange={(e) => setT({ ...t, description: e.target.value })} />
        </Field>
        <Field label="Used for" required>
          <NativeSelect value={t.transitionType} onChange={(e) => setT({ ...t, transitionType: e.target.value as TransitionType })}>
            {TYPES.map((type) => <option key={type} value={type}>{TRANSITION[type].label}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Department" hint="Leave as all departments unless this is specific to one.">
          <NativeSelect value={t.departmentId ?? ""} onChange={(e) => setT({ ...t, departmentId: e.target.value || null })}>
            <option value="">All departments</option>
            {options.data?.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </NativeSelect>
        </Field>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm sm:col-span-2">
          <input type="checkbox" className="size-4 accent-primary" checked={t.isActive} onChange={(e) => setT({ ...t, isActive: e.target.checked })} />
          <span>
            <span className="font-medium">Active</span>
            <span className="text-muted-foreground"> — can be chosen when starting a new transition</span>
          </span>
        </label>
      </fieldset>

      <section>
        <div className="mb-3 flex items-end justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">Tasks ({t.tasks.length})</h2>
            <p className="text-xs text-muted-foreground">Timing is relative to the {milestone} date. Negative means before it.</p>
          </div>
        </div>
        {errors.tasks ? <p role="alert" className="mb-3 text-sm text-destructive">{errors.tasks}</p> : null}
        <ol className="flex flex-col gap-3">
          {t.tasks.map((task, i) => (
            <li key={task.key}>
              <fieldset disabled={!canManage} className="panel p-4">
                <legend className="sr-only">Task {i + 1}</legend>
                <div className="flex items-start gap-2">
                  <span className="mt-2.5 w-6 shrink-0 text-center text-xs font-medium text-muted-foreground tabular-nums">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <Input aria-label={`Title of task ${i + 1}`} aria-invalid={!!errors[`task:${task.key}`] || undefined} placeholder="Task title" className="h-10 font-medium" maxLength={160} value={task.title} onChange={(e) => setTask(task.key, { title: e.target.value })} />
                    {errors[`task:${task.key}`] ? <p role="alert" className="mt-1 text-xs text-destructive">{errors[`task:${task.key}`]}</p> : null}
                  </div>
                  {canManage ? (
                    <div className="flex shrink-0">
                      <Button type="button" variant="ghost" size="icon-lg" aria-label={`Move task ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp aria-hidden /></Button>
                      <Button type="button" variant="ghost" size="icon-lg" aria-label={`Move task ${i + 1} down`} disabled={i === t.tasks.length - 1} onClick={() => move(i, 1)}><ArrowDown aria-hidden /></Button>
                      <Button type="button" variant="ghost" size="icon-lg" aria-label={`Remove task ${i + 1}`} onClick={() => removeTask(task.key)}><Trash2 aria-hidden /></Button>
                    </div>
                  ) : null}
                </div>
                <div className="mt-3 grid grid-cols-1 gap-3 pl-8 sm:grid-cols-[1fr_9rem]">
                  <NativeSelect aria-label={`Owner of task ${i + 1}`} value={task.ownerRole} onChange={(e) => setTask(task.key, { ownerRole: e.target.value as OwnerRole })}>
                    {OWNER_ROLES.map((r) => <option key={r} value={r}>{OWNER_ROLE[r]}</option>)}
                  </NativeSelect>
                  <div className="relative">
                    <Input aria-label={`Days from the ${milestone} date for task ${i + 1}`} type="number" min={-120} max={120} className="h-10 pr-12 tabular-nums" value={task.dueOffsetDays} onChange={(e) => setTask(task.key, { dueOffsetDays: Math.max(-120, Math.min(120, Math.trunc(Number(e.target.value)) || 0)) })} />
                    <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">days</span>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 pl-8">
                  {([["isCritical", "Critical"], ["requiresEvidence", "Needs evidence"], ["requiresApproval", "Needs approval"]] as const).map(([field, label]) => (
                    <label key={field} className="flex min-h-9 cursor-pointer items-center gap-2 text-sm">
                      <input type="checkbox" className="size-4 accent-primary" checked={task[field]} onChange={(e) => setTask(task.key, { [field]: e.target.checked })} />
                      {label}
                    </label>
                  ))}
                </div>
                <div className="mt-2 pl-8">
                  <NativeSelect aria-label={`Completion condition for task ${i + 1}`} value={task.gate} onChange={(e) => setTask(task.key, { gate: e.target.value as TaskGate })}>
                    {(Object.keys(GATE) as TaskGate[]).map((g) => (
                      <option key={g} value={g}>
                        {g === "NONE" ? "Can be completed any time" : `Only when: ${GATE[g].toLowerCase()}`}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                {t.tasks.length > 1 ? (
                  <details className="mt-2 pl-8">
                    <summary className="flex min-h-9 w-fit items-center gap-1.5 rounded-md text-sm text-muted-foreground hover:text-foreground">
                      <Link2 className="size-4" aria-hidden />
                      {task.dependsOn.length ? `Depends on ${task.dependsOn.length} task${task.dependsOn.length === 1 ? "" : "s"}` : "No dependencies"}
                    </summary>
                    <div className="mt-1 max-h-44 overflow-y-auto rounded-lg border p-1">
                      {t.tasks.filter((o) => o.key !== task.key).map((o) => (
                        <label key={o.key} className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-sm hover:bg-accent/50">
                          <input type="checkbox" className="size-4 accent-primary" checked={task.dependsOn.includes(o.key)} onChange={(e) => setTask(task.key, { dependsOn: e.target.checked ? [...task.dependsOn, o.key] : task.dependsOn.filter((d) => d !== o.key) })} />
                          <span className="min-w-0 flex-1 truncate">{o.title || "Untitled task"}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">{OWNER_ROLE[o.ownerRole]}</span>
                        </label>
                      ))}
                    </div>
                  </details>
                ) : null}
              </fieldset>
            </li>
          ))}
        </ol>
        {canManage ? (
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <Button type="button" variant="outline" size="lg" className="h-10 flex-1 border-dashed" disabled={t.tasks.length >= 60} onClick={() => setT({ ...t, tasks: [...t.tasks, blankTask()] })}>
              <Plus aria-hidden />
              Add task
            </Button>
            {ai.data?.enabled ? (
              <Button type="button" variant="outline" size="lg" className="h-10" onClick={() => setSuggesting(true)}>
                <Sparkles aria-hidden />
                Suggest tasks
              </Button>
            ) : null}
          </div>
        ) : null}
      </section>

      {canManage ? (
        <div className="sticky bottom-3 z-20 flex flex-col-reverse gap-2 rounded-2xl p-3 glass sm:flex-row sm:items-center sm:justify-end">
          {dirty ? <span className="text-sm text-muted-foreground sm:mr-auto sm:pl-2">Unsaved changes</span> : null}
          <Button type="button" variant="outline" size="lg" className="h-10" nativeButton={false} render={<Link href="/templates" />}>
            {dirty ? "Discard" : "Back"}
          </Button>
          <Button type="submit" size="lg" className="h-10 sm:min-w-36" disabled={save.isPending || (!!existing && !dirty)}>
            {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {existing ? "Save template" : "Create template"}
          </Button>
        </div>
      ) : null}

      <SuggestTasks
        open={suggesting}
        onClose={() => setSuggesting(false)}
        transitionType={t.transitionType}
        existingTitles={t.tasks.map((x) => x.title).filter(Boolean)}
        onAdd={(s) => setT((x) => ({ ...x, tasks: [...x.tasks, { ...blankTask(), title: s.title, description: s.description ?? null, ownerRole: s.ownerRole, dueOffsetDays: s.dueOffsetDays, isCritical: s.isCritical, priority: s.isCritical ? "HIGH" : "MEDIUM" }] }))}
      />
      <ConfirmDialog open={confirmDelete} onClose={() => setConfirmDelete(false)} title={`Delete “${existing?.name}”?`} description="It can no longer be used for new transitions. Workflows already generated from it keep all their tasks." confirmLabel="Delete template" destructive pending={remove.isPending} onConfirm={() => remove.mutate()} />
    </form>
  );
}
