"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CircleAlert, CircleHelp, KeyRound, Loader2, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Field } from "@/components/shared/field";
import { ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useEmployeeOptions, WORK_MODE } from "@/lib/employees";
import { INTERNAL_KIND } from "@/lib/labels";
import { PRIORITY, type Priority } from "@/lib/responsibilities";
import { cn } from "@/lib/utils";

interface Named {
  id: string;
  name?: string;
  title?: string;
  fullName?: string;
}
interface State {
  jobTitle: string;
  department: Named | null;
  role: Named | null;
  manager: Named | null;
  location: string;
  workMode: string;
}
interface Preview {
  employee: { id: string; fullName: string; status: string };
  current: State;
  proposed: State;
  changes: { field: string; from: string | null; to: string | null }[];
  access: { toAdd: string[]; toReview: { id: string; system: string }[]; unchanged: string[] };
  training: string[];
  equipment: string[];
  departmentRequirements: string[];
  responsibilities: { id: string; name: string; priority: Priority; successor: { fullName: string } | null; needsDocumentation: boolean }[];
  approvals: string[];
  notTracked: string[];
}
interface Template {
  id: string;
  name: string;
  isActive: boolean;
  taskCount: number;
}

const chip = "inline-flex h-6 items-center rounded-full bg-muted px-2 text-xs font-medium";
const blank = { toJobTitle: "", toDepartmentId: "", toRoleId: "", toManagerId: "", toLocation: "", toWorkMode: "" };
// Which kinds usually mean the person's responsibilities move with the change.
const HANDS_OVER = new Set(["DEPARTMENT_CHANGE", "TEAM_TRANSFER", "ROLE_CHANGE"]);

export function InternalWizard() {
  const router = useRouter();
  const qc = useQueryClient();
  const options = useEmployeeOptions();
  const templates = useQuery({ queryKey: ["templates", "INTERNAL"], queryFn: () => api<Template[]>("/templates", { query: { type: "INTERNAL" } }) });

  const [employeeId, setEmployeeId] = useState("");
  const [kind, setKind] = useState("ROLE_CHANGE");
  const [to, setTo] = useState(blank);
  const [effectiveDate, setEffectiveDate] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [notes, setNotes] = useState("");
  const [transfer, setTransfer] = useState<string[] | null>(null); // null = follow the default for this kind
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  // The preview follows the form after a short pause.
  const [debounced, setDebounced] = useState({ employeeId, to });
  useEffect(() => {
    const t = setTimeout(() => setDebounced({ employeeId, to }), 300);
    return () => clearTimeout(t);
  }, [employeeId, to]);
  const preview = useQuery({
    queryKey: ["internal-preview", debounced],
    queryFn: () => api<Preview>("/internal-transitions/preview", { method: "POST", body: { employeeId: debounced.employeeId, ...debounced.to } }),
    enabled: !!debounced.employeeId,
    placeholderData: (prev) => prev,
    retry: false,
  });
  const p = preview.data && preview.data.employee.id === employeeId ? preview.data : undefined;
  const activeTemplates = templates.data?.filter((t) => t.isActive) ?? [];
  const chosenTemplate = templateId || activeTemplates[0]?.id || "";
  const selected = transfer ?? (HANDS_OVER.has(kind) ? (p?.responsibilities.map((r) => r.id) ?? []) : []);

  const create = useMutation({
    mutationFn: () => api<{ id: string }>("/internal-transitions", { method: "POST", body: { employeeId, internalKind: kind, ...to, effectiveDate, templateId: chosenTemplate, notes, transferResponsibilityIds: selected } }),
    onSuccess: async ({ id }) => {
      await qc.invalidateQueries({ queryKey: ["cases"] });
      toast.success("Draft created. Review the tasks, then send it for approval.");
      router.push(`/transitions/${id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.fields) setErrors(err.fields);
      setFormError(err instanceof ApiError && err.fields ? (Object.values(err.fields)[0] ?? err.message) : errorMessage(err));
    },
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (!employeeId) found.employeeId = "Choose an employee.";
    if (!effectiveDate) found.effectiveDate = "Choose the date the change takes effect.";
    if (!chosenTemplate) found.templateId = "Choose a workflow template.";
    if (p && p.changes.length === 0) found.employeeId = "Nothing changes yet. Set at least one new value below.";
    setErrors(found);
    setFormError(Object.keys(found).length ? "Fix the highlighted fields first." : null);
    if (!Object.keys(found).length) create.mutate();
  }

  if (options.isPending || templates.isPending) return <Skeleton className="h-[34rem] w-full rounded-2xl" />;
  if (options.error || templates.error || !options.data) return <div className="panel"><ErrorState message={errorMessage(options.error ?? templates.error)} onRetry={() => { void options.refetch(); void templates.refetch(); }} /></div>;
  const { departments, roles, people, locations } = options.data;
  const set = (key: keyof typeof blank, value: string) => setTo((t) => ({ ...t, [key]: value }));
  const label = (v: Named | string | null) => (v === null ? "Not set" : typeof v === "string" ? v : (v.name ?? v.title ?? v.fullName ?? ""));
  const previewError = preview.error instanceof ApiError ? preview.error : null;

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5">
      {formError ? (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {formError}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-2">
        {/* Left: the proposal */}
        <div className="flex flex-col gap-5">
          <fieldset className="panel grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
            <legend className="sr-only">Who and what</legend>
            <p className="col-span-full text-sm font-semibold" aria-hidden>1. Who is moving</p>
            <Field label="Employee" required error={errors.employeeId} className="sm:col-span-2">
              <NativeSelect value={employeeId} onChange={(e) => { setEmployeeId(e.target.value); setTo(blank); setTransfer(null); setErrors({}); }}>
                <option value="">Select an employee</option>
                {people.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.fullName} — {x.jobTitle}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Type of change" required>
              <NativeSelect value={kind} onChange={(e) => { setKind(e.target.value); setTransfer(null); }}>
                {Object.entries(INTERNAL_KIND).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Effective date" required error={errors.effectiveDate}>
              <Input className="h-10" type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />
            </Field>
          </fieldset>

          <fieldset disabled={!employeeId} className="panel grid grid-cols-1 gap-4 p-5 disabled:opacity-60 sm:grid-cols-2">
            <legend className="sr-only">New configuration</legend>
            <div className="col-span-full">
              <p className="text-sm font-semibold" aria-hidden>2. What changes</p>
              <p className="text-xs text-muted-foreground">Leave a field as “No change” to keep the current value.</p>
            </div>
            <Field label="New job title" error={errors.toJobTitle}>
              <Input className="h-10" placeholder={p ? p.current.jobTitle : "No change"} value={to.toJobTitle} onChange={(e) => set("toJobTitle", e.target.value)} />
            </Field>
            <Field label="New department" error={errors.toDepartmentId}>
              <NativeSelect value={to.toDepartmentId} onChange={(e) => set("toDepartmentId", e.target.value)}>
                <option value="">No change</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </NativeSelect>
            </Field>
            <Field label="New role" error={errors.toRoleId} hint="Drives the access and training changes.">
              <NativeSelect value={to.toRoleId} onChange={(e) => set("toRoleId", e.target.value)}>
                <option value="">No change</option>
                {roles.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
              </NativeSelect>
            </Field>
            <Field label="New manager" error={errors.toManagerId}>
              <NativeSelect value={to.toManagerId} onChange={(e) => set("toManagerId", e.target.value)}>
                <option value="">No change</option>
                {people.filter((x) => x.id !== employeeId).map((x) => <option key={x.id} value={x.id}>{x.fullName} — {x.jobTitle}</option>)}
              </NativeSelect>
            </Field>
            <Field label="New location" error={errors.toLocation}>
              <Input className="h-10" list="move-locations" placeholder={p ? p.current.location : "No change"} value={to.toLocation} onChange={(e) => set("toLocation", e.target.value)} />
            </Field>
            <Field label="New work arrangement" error={errors.toWorkMode}>
              <NativeSelect value={to.toWorkMode} onChange={(e) => set("toWorkMode", e.target.value)}>
                <option value="">No change</option>
                {Object.entries(WORK_MODE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </NativeSelect>
            </Field>
            <datalist id="move-locations">{locations.map((l) => <option key={l} value={l} />)}</datalist>
          </fieldset>

          <fieldset className="panel grid grid-cols-1 gap-4 p-5">
            <legend className="sr-only">Workflow</legend>
            <p className="text-sm font-semibold" aria-hidden>3. Workflow</p>
            <Field label="Workflow template" required error={errors.templateId} hint={activeTemplates.length ? "Tasks are generated as a draft you can edit." : undefined}>
              <NativeSelect value={chosenTemplate} onChange={(e) => setTemplateId(e.target.value)}>
                {activeTemplates.length === 0 ? <option value="">No active internal-move templates</option> : null}
                {activeTemplates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.taskCount} tasks)</option>)}
              </NativeSelect>
            </Field>
            <Field label="Notes" hint="Optional. Visible to everyone with a task.">
              <Textarea rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </fieldset>
        </div>

        {/* Right: impact preview */}
        <section aria-label="Impact preview" aria-busy={preview.isFetching} className={cn("panel flex flex-col gap-5 p-5 transition-opacity duration-150 lg:sticky lg:top-20 lg:self-start", preview.isFetching && p && "opacity-70")}>
          <div>
            <h2 className="text-sm font-semibold">Impact preview</h2>
            <p className="text-xs text-muted-foreground">Calculated from the records as you type. Nothing is saved yet.</p>
          </div>
          {!employeeId ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Choose an employee to see what the move affects.</p>
          ) : previewError ? (
            <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2.5 text-sm text-destructive">{Object.values(previewError.fields ?? {})[0] ?? previewError.message}</p>
          ) : !p ? (
            <Skeleton className="h-64 w-full" />
          ) : (
            <>
              <div>
                <h3 className="text-xs font-semibold">Current → proposed</h3>
                {p.changes.length ? (
                  <dl className="mt-1.5 flex flex-col">
                    {p.changes.map((c) => (
                      <div key={c.field} className="grid grid-cols-[6.5rem_1fr] items-baseline gap-x-3 border-b py-2 text-sm last:border-0">
                        <dt className="text-xs text-muted-foreground">{c.field}</dt>
                        <dd className="flex flex-wrap items-center gap-x-2">
                          <span className="text-muted-foreground line-through">{c.field === "Work arrangement" ? (WORK_MODE[c.from ?? ""] ?? c.from) : (c.from ?? "Not set")}</span>
                          <ArrowRight className="size-3.5 text-muted-foreground" aria-label="becomes" />
                          <span className="font-semibold">{c.field === "Work arrangement" ? (WORK_MODE[c.to ?? ""] ?? c.to) : (c.to ?? "Not set")}</span>
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="mt-1 text-sm text-muted-foreground">
                    No changes yet. Currently {p.current.jobTitle}, {label(p.current.department)}, reporting to {label(p.current.manager)}.
                  </p>
                )}
              </div>

              <div>
                <h3 className="flex items-center gap-1.5 text-xs font-semibold"><KeyRound className="size-3.5" aria-hidden />Access</h3>
                <dl className="mt-1.5 flex flex-col gap-2.5 text-sm">
                  <div>
                    <dt className="text-xs text-muted-foreground">To add ({p.access.toAdd.length}) — proposed to Security, not granted automatically</dt>
                    <dd className="mt-1 flex flex-wrap gap-1.5">{p.access.toAdd.length ? p.access.toAdd.map((a) => <span key={a} className={cn(chip, "bg-status-ready/12 text-status-ready")}>+ {a}</span>) : <span className="text-muted-foreground">None</span>}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">To review for removal ({p.access.toReview.length}) — no longer part of the new role</dt>
                    <dd className="mt-1 flex flex-wrap gap-1.5">{p.access.toReview.length ? p.access.toReview.map((a) => <span key={a.id} className={cn(chip, "bg-status-risk/12 text-status-risk")}>− {a.system}</span>) : <span className="text-muted-foreground">None</span>}</dd>
                  </div>
                </dl>
              </div>

              {p.training.length || p.equipment.length || p.departmentRequirements.length ? (
                <div className="flex flex-col gap-2.5">
                  {[["Training required", p.training], ["Additional equipment", p.equipment], ["New department requires", p.departmentRequirements]].map(([title, items]) =>
                    (items as string[]).length ? (
                      <div key={title as string}>
                        <h3 className="text-xs font-semibold">{title}</h3>
                        <ul className="mt-1 flex flex-wrap gap-1.5">{(items as string[]).map((x) => <li key={x} className={chip}>{x}</li>)}</ul>
                      </div>
                    ) : null,
                  )}
                </div>
              ) : null}

              <fieldset>
                <legend className="text-xs font-semibold">Responsibilities to hand over ({selected.length} of {p.responsibilities.length})</legend>
                {p.responsibilities.length ? (
                  <div className="mt-1.5 flex flex-col">
                    {p.responsibilities.map((r) => (
                      <label key={r.id} className="flex min-h-11 cursor-pointer items-center gap-2.5 border-b py-1.5 text-sm last:border-0">
                        <input type="checkbox" className="size-4 accent-primary" checked={selected.includes(r.id)} onChange={(e) => setTransfer(e.target.checked ? [...selected, r.id] : selected.filter((x) => x !== r.id))} />
                        <span className="min-w-0 flex-1 truncate">{r.name}</span>
                        <span className={cn("inline-flex h-5 items-center rounded-full px-1.5 text-[0.6875rem] font-medium", PRIORITY[r.priority].className)}>{PRIORITY[r.priority].label}</span>
                      </label>
                    ))}
                    <p className="mt-1.5 text-xs text-muted-foreground">Ticked responsibilities get a handover plan on the case. Unticked ones stay with {p.employee.fullName.split(" ")[0]}.</p>
                  </div>
                ) : (
                  <p className="mt-1 text-sm text-muted-foreground">None recorded for this employee.</p>
                )}
              </fieldset>

              <div>
                <h3 className="flex items-center gap-1.5 text-xs font-semibold"><ShieldCheck className="size-3.5" aria-hidden />Approvals needed</h3>
                <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">{p.approvals.map((a) => <li key={a}>{a}</li>)}</ul>
              </div>
              {p.notTracked.length ? (
                <div className="rounded-xl border border-dashed p-3">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold"><CircleHelp className="size-3.5 text-muted-foreground" aria-hidden />Not in the records</h3>
                  <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">{p.notTracked.map((n) => <li key={n}>{n}</li>)}</ul>
                </div>
              ) : null}
            </>
          )}
        </section>
      </div>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" size="lg" className="h-10" nativeButton={false} render={<Link href="/transitions" />}>
          Cancel
        </Button>
        <Button type="submit" size="lg" className="h-10 sm:min-w-44" disabled={create.isPending}>
          {create.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {create.isPending ? "Creating…" : "Create draft workflow"}
        </Button>
      </div>
    </form>
  );
}
