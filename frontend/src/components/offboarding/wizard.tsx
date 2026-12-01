"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, CircleHelp, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Field } from "@/components/shared/field";
import { ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useEmployeeOptions } from "@/lib/employees";
import { relativeDay } from "@/lib/format";
import { PRIORITY, type Priority } from "@/lib/responsibilities";
import { cn } from "@/lib/utils";

interface Preview {
  employee: { id: string; fullName: string; jobTitle: string; department: string | null; manager: { fullName: string } | null };
  summary: { responsibilities: number; withoutSuccessor: number; critical: number; criticalWithoutSuccessor: number; undocumented: number; knowledgeNotVerified: number; access: number; assets: number; directReports: number; pendingWork: number };
  responsibilities: { id: string; name: string; priority: Priority; successor: { fullName: string } | null; documented: boolean }[];
  projects: string[];
  pendingWork: { id: string; title: string; dueDate: string; forEmployee: string }[];
  access: { id: string; system: string }[];
  assets: { id: string; name: string; assetTag: string }[];
  directReports: { id: string; fullName: string }[];
  notTracked: string[];
}
interface Template {
  id: string;
  name: string;
  isActive: boolean;
  taskCount: number;
}

const DEPARTURE = { RESIGNATION: "Resignation", TERMINATION: "Termination", RETIREMENT: "Retirement", CONTRACT_END: "End of contract", OTHER: "Other" };
const chip = "inline-flex h-6 items-center rounded-full bg-muted px-2 text-xs font-medium";

export function OffboardingWizard() {
  const router = useRouter();
  const qc = useQueryClient();
  const options = useEmployeeOptions();
  const templates = useQuery({ queryKey: ["templates", "OFFBOARDING"], queryFn: () => api<Template[]>("/templates", { query: { type: "OFFBOARDING" } }) });
  const [employeeId, setEmployeeId] = useState("");
  const [lastWorkingDay, setLastWorkingDay] = useState("");
  const [departureType, setDepartureType] = useState("RESIGNATION");
  const [templateId, setTemplateId] = useState("");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const preview = useQuery({ queryKey: ["offboarding-preview", employeeId], queryFn: () => api<Preview>(`/offboarding/preview/${employeeId}`), enabled: !!employeeId });
  const p = preview.data;
  const activeTemplates = templates.data?.filter((t) => t.isActive) ?? [];
  const chosenTemplate = templateId || activeTemplates[0]?.id || "";

  const create = useMutation({
    mutationFn: () => api<{ id: string }>("/offboarding", { method: "POST", body: { employeeId, lastWorkingDay, departureType, templateId: chosenTemplate, notes } }),
    onSuccess: async ({ id }) => {
      await qc.invalidateQueries({ queryKey: ["cases"] });
      toast.success("Draft created. Nothing is official until it is activated.");
      router.push(`/offboarding/${id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.fields) setErrors(err.fields);
      setFormError(err instanceof ApiError && err.fields ? (Object.values(err.fields)[0] ?? err.message) : errorMessage(err));
    },
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (!employeeId) found.employeeId = "Choose who is leaving.";
    if (!lastWorkingDay) found.lastWorkingDay = "Enter their last working day.";
    if (!chosenTemplate) found.templateId = "Choose a workflow template.";
    setErrors(found);
    setFormError(Object.keys(found).length ? "Fix the highlighted fields first." : null);
    if (!Object.keys(found).length) create.mutate();
  }

  if (options.isPending || templates.isPending) return <Skeleton className="h-[30rem] w-full rounded-2xl" />;
  if (options.error || templates.error || !options.data) return <div className="panel"><ErrorState message={errorMessage(options.error ?? templates.error)} onRetry={() => { void options.refetch(); void templates.refetch(); }} /></div>;

  const facts = p
    ? ([
        ["Responsibilities", p.summary.responsibilities, false],
        ["…without a successor", p.summary.withoutSuccessor, true],
        ["…critical or high, no successor", p.summary.criticalWithoutSuccessor, true],
        ["…with nothing written down", p.summary.undocumented, true],
        ["Knowledge items not verified", p.summary.knowledgeNotVerified, true],
        ["Systems with access", p.summary.access, false],
        ["Assets to recover", p.summary.assets, false],
        ["Direct reports", p.summary.directReports, true],
        ["Tasks owed to others", p.summary.pendingWork, true],
      ] as const)
    : [];

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5">
      {formError ? (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {formError}
        </p>
      ) : null}
      <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-2">
        <fieldset className="panel grid h-fit grid-cols-1 gap-4 p-5 sm:grid-cols-2">
          <legend className="sr-only">Departure details</legend>
          <Field label="Employee" required error={errors.employeeId} className="sm:col-span-2">
            <NativeSelect value={employeeId} onChange={(e) => { setEmployeeId(e.target.value); setErrors({}); }}>
              <option value="">Select who is leaving</option>
              {options.data.people.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.fullName} — {x.jobTitle}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Last working day" required error={errors.lastWorkingDay} hint="Task due dates count back from this.">
            <Input className="h-10" type="date" value={lastWorkingDay} onChange={(e) => setLastWorkingDay(e.target.value)} />
          </Field>
          <Field label="Departure type" required>
            <NativeSelect value={departureType} onChange={(e) => setDepartureType(e.target.value)}>
              {Object.entries(DEPARTURE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Manager" className="sm:col-span-2" hint="Owns the handover planning. Taken from the employee's record.">
            <Input className="h-10" readOnly tabIndex={-1} value={!employeeId ? "" : preview.isPending ? "Loading…" : (p?.employee.manager?.fullName ?? "No manager on record")} />
          </Field>
          <Field label="Workflow template" required error={errors.templateId} className="sm:col-span-2">
            <NativeSelect value={chosenTemplate} onChange={(e) => setTemplateId(e.target.value)}>
              {activeTemplates.length === 0 ? <option value="">No active offboarding templates</option> : null}
              {activeTemplates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.taskCount} tasks)</option>)}
            </NativeSelect>
          </Field>
          <Field label="Notes" className="sm:col-span-2" hint="Optional. Visible to everyone with a task — keep sensitive reasons out.">
            <Textarea rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </fieldset>

        <section aria-label="Departure impact" aria-busy={preview.isFetching} className="panel flex flex-col gap-5 p-5">
          <div>
            <h2 className="text-sm font-semibold">What this departure affects</h2>
            <p className="text-xs text-muted-foreground">Read from the records. Missing information is listed, not guessed.</p>
          </div>
          {!employeeId ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Choose an employee to see what needs handing over.</p>
          ) : preview.error ? (
            <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2.5 text-sm text-destructive">{errorMessage(preview.error)}</p>
          ) : !p ? (
            <Skeleton className="h-72 w-full" />
          ) : (
            <>
              <dl className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
                {facts.map(([label, value, warn]) => (
                  <div key={label} className="flex items-center justify-between gap-3 border-b py-2 text-sm">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className={cn("font-semibold tabular-nums", warn && value > 0 && "text-status-risk")}>{value}</dd>
                  </div>
                ))}
              </dl>
              {p.responsibilities.length ? (
                <div>
                  <h3 className="text-xs font-semibold">Responsibilities</h3>
                  <ul className="mt-1.5 flex flex-col">
                    {p.responsibilities.map((r) => (
                      <li key={r.id} className="flex items-center gap-2.5 border-b py-2 text-sm last:border-0">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{r.name}</span>
                          <span className={cn("block truncate text-xs", r.successor ? "text-muted-foreground" : "text-status-risk")}>
                            {r.successor ? `Successor: ${r.successor.fullName}` : "No successor"}
                            {r.documented ? "" : " · nothing written down"}
                          </span>
                        </span>
                        <span className={cn("inline-flex h-5 items-center rounded-full px-1.5 text-[0.6875rem] font-medium", PRIORITY[r.priority].className)}>{PRIORITY[r.priority].label}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {[
                ["Access to review", p.access.map((a) => a.system)],
                ["Assets to recover", p.assets.map((a) => `${a.name} (${a.assetTag})`)],
                ["Projects affected", p.projects],
                ["Direct reports needing a new manager", p.directReports.map((d) => d.fullName)],
                ["Tasks they still owe others", p.pendingWork.map((t) => `${t.title} — for ${t.forEmployee}, due ${relativeDay(t.dueDate)}`)],
              ].map(([title, items]) =>
                (items as string[]).length ? (
                  <div key={title as string}>
                    <h3 className="text-xs font-semibold">{title}</h3>
                    <ul className="mt-1.5 flex flex-wrap gap-1.5">{(items as string[]).map((x) => <li key={x} className={chip}>{x}</li>)}</ul>
                  </div>
                ) : null,
              )}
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

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
        <p className="text-xs text-muted-foreground sm:mr-auto">Creates a draft. The employee&apos;s status changes to “On notice” only when the offboarding is activated.</p>
        <Button variant="outline" size="lg" className="h-10" nativeButton={false} render={<Link href="/offboarding" />}>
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
