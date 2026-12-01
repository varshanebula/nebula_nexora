"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Check, CircleAlert, Loader2, Plus, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Field } from "@/components/shared/field";
import { ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useCan } from "@/lib/auth";
import { EMPLOYMENT_TYPE, useEmployee, useEmployeeOptions, WORK_MODE, type EmployeeListItem } from "@/lib/employees";
import { formatDate } from "@/lib/format";
import { OWNER_ROLE, REQUIREMENT_KIND, type OwnerRole, type RequirementKind } from "@/lib/transitions";
import { cn } from "@/lib/utils";

const personSchema = z.object({
  fullName: z.string().trim().min(2, "Enter the full name."),
  email: z.email("Enter a valid email address."),
  personalEmail: z.union([z.literal(""), z.email("Enter a valid email address.")]),
  jobTitle: z.string().trim().min(2, "Enter a job title."),
  departmentId: z.string().min(1, "Choose a department."),
  roleId: z.string(),
  managerId: z.string().min(1, "Choose a manager — they own several onboarding tasks."),
  employmentType: z.enum(["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"]),
  location: z.string().trim().min(2, "Enter a location."),
  workMode: z.enum(["ONSITE", "HYBRID", "REMOTE"]),
  joiningDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a joining date."),
});
type Person = z.infer<typeof personSchema>;
type Requirement = { kind: RequirementKind; name: string };
interface Template {
  id: string;
  name: string;
  description: string | null;
  isActive: boolean;
  department: string | null;
  taskCount: number;
  criticalCount: number;
  ownerRoles: OwnerRole[];
}

const STEPS = ["Person", "Requirements", "Workflow", "Review"];
const KINDS = Object.keys(REQUIREMENT_KIND) as RequirementKind[];

export function OnboardingWizard() {
  const router = useRouter();
  const qc = useQueryClient();
  const canCreateEmployee = useCan("employees:create");
  const options = useEmployeeOptions();
  const templates = useQuery({ queryKey: ["templates", "ONBOARDING"], queryFn: () => api<Template[]>("/templates", { query: { type: "ONBOARDING" } }) });
  const joiners = useQuery({
    queryKey: ["employees", "list", "pre-joining"],
    queryFn: () => api<{ items: EmployeeListItem[] }>("/employees", { query: { status: "PRE_JOINING", pageSize: 100, sort: "joiningDate" } }),
  });

  const [step, setStep] = useState(0);
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [existingId, setExistingId] = useState("");
  const [existingError, setExistingError] = useState<string>();
  const [requirements, setRequirements] = useState<Requirement[]>([]);
  // Requirements are suggested from the role once per person/role choice, then left alone.
  const [suggestedFor, setSuggestedFor] = useState<string | null>(null);
  const [templateId, setTemplateId] = useState("");
  const [notes, setNotes] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const existing = useEmployee(existingId);

  const form = useForm<Person>({
    resolver: zodResolver(personSchema),
    defaultValues: { fullName: "", email: "", personalEmail: "", jobTitle: "", departmentId: "", roleId: "", managerId: "", employmentType: "FULL_TIME", location: "", workMode: "HYBRID", joiningDate: "" },
  });
  const { register, formState: { errors } } = form;
  const departmentId = useWatch({ control: form.control, name: "departmentId" });

  const create = useMutation({
    mutationFn: () => {
      const p = form.getValues();
      return api<{ id: string }>("/onboarding", {
        method: "POST",
        body: { ...(mode === "new" ? { newEmployee: { ...p, skills: [] } } : { employeeId: existingId }), templateId, notes, requirements },
      });
    },
    onSuccess: async ({ id }) => {
      await qc.invalidateQueries({ queryKey: ["cases"] });
      void qc.invalidateQueries({ queryKey: ["employees"] });
      toast.success("Draft created. Review the tasks, then activate.");
      router.push(`/onboarding/${id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.fields) {
        // Send the user back to the step that owns the failing field.
        const personFields = Object.keys(err.fields).filter((f) => f in personSchema.shape);
        if (personFields.length) {
          for (const f of personFields) form.setError(f as keyof Person, { message: err.fields[f] });
          setStep(0);
        } else if (err.fields.employeeId) {
          setExistingError(err.fields.employeeId);
          setStep(0);
        } else if (err.fields.templateId) setStep(2);
        setFormError(Object.values(err.fields)[0] ?? err.message);
      } else {
        if (err instanceof ApiError && err.status === 409) setStep(0);
        setFormError(errorMessage(err));
      }
    },
  });

  if (options.isPending || templates.isPending) return <Skeleton className="h-[34rem] w-full rounded-2xl" />;
  const loadError = options.error ?? templates.error;
  if (loadError || !options.data || !templates.data) return <div className="panel"><ErrorState message={errorMessage(loadError)} onRetry={() => { void options.refetch(); void templates.refetch(); }} /></div>;

  const { departments, roles, people, locations } = options.data;
  const activeTemplates = templates.data.filter((t) => t.isActive);
  const roleChoices = roles.filter((r) => !departmentId || !r.departmentId || r.departmentId === departmentId);
  const person = form.getValues();
  const summary =
    mode === "new"
      ? { name: person.fullName, title: person.jobTitle, joining: person.joiningDate, manager: people.find((p) => p.id === person.managerId)?.fullName, department: departments.find((d) => d.id === person.departmentId)?.name }
      : { name: existing.data?.fullName, title: existing.data?.jobTitle, joining: existing.data?.joiningDate, manager: existing.data?.manager?.fullName, department: existing.data?.department?.name };
  const template = activeTemplates.find((t) => t.id === templateId);

  async function next() {
    setFormError(null);
    if (step === 0) {
      if (mode === "new") {
        if (!(await form.trigger())) return;
      } else {
        if (!existingId) return setExistingError("Choose who is joining.");
        if (!existing.data) return; // still loading their record
      }
      const roleKey = mode === "new" ? `new:${form.getValues("roleId")}` : `existing:${existingId}`;
      if (roleKey !== suggestedFor) {
        const fromRole = mode === "new" ? roles.find((r) => r.id === form.getValues("roleId"))?.requirements : existing.data?.role?.requirements;
        setRequirements(fromRole ?? []);
        setSuggestedFor(roleKey);
      }
    }
    if (step === 2 && !templateId) return setFormError("Choose a workflow template.");
    setStep(step + 1);
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Progress */}
      <ol className="flex items-center gap-2" aria-label="Steps">
        {STEPS.map((label, i) => (
          <li key={label} aria-current={i === step ? "step" : undefined} className="flex flex-1 flex-col gap-1.5">
            <span className={cn("h-1 rounded-full transition-colors duration-200", i <= step ? "bg-primary" : "bg-muted")} />
            <span className={cn("text-xs font-medium", i === step ? "text-foreground" : "text-muted-foreground")}>
              <span className="tabular-nums">{i + 1}.</span> <span className={cn(i !== step && "hidden sm:inline")}>{label}</span>
            </span>
          </li>
        ))}
      </ol>

      {formError ? (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {formError}
        </p>
      ) : null}

      {step === 0 ? (
        <section className="panel flex flex-col gap-5 p-5">
          <div>
            <h2 className="text-sm font-semibold">Who is joining?</h2>
            <div role="radiogroup" aria-label="Employee source" className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {([
                ["new", "Someone new", "Create their employee record now"],
                ["existing", "Already in the directory", "Pick a person who hasn't joined yet"],
              ] as const).map(([value, title, hint]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={mode === value}
                  disabled={value === "new" && !canCreateEmployee}
                  onClick={() => setMode(value)}
                  className={cn("min-h-11 rounded-xl border px-4 py-3 text-left transition-colors duration-150 disabled:opacity-50", mode === value ? "border-primary/60 bg-primary/5" : "hover:bg-accent/40")}
                >
                  <span className="block text-sm font-medium">{title}</span>
                  <span className="block text-xs text-muted-foreground">{value === "new" && !canCreateEmployee ? "Your role can't create employee records" : hint}</span>
                </button>
              ))}
            </div>
          </div>

          {mode === "existing" ? (
            <div className="flex flex-col gap-3">
              <Field label="Employee" required error={existingError} hint={joiners.data && !joiners.data.items.length ? "Nobody in the directory is waiting to join." : undefined}>
                <NativeSelect value={existingId} disabled={joiners.isPending} onChange={(e) => { setExistingId(e.target.value); setExistingError(undefined); }}>
                  <option value="">{joiners.isPending ? "Loading…" : "Select a person"}</option>
                  {joiners.data?.items.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.fullName} — {e.jobTitle}, joins {formatDate(e.joiningDate)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              {existingId && existing.data ? (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl bg-muted/50 p-4 text-sm sm:grid-cols-4">
                  {[["Department", existing.data.department?.name], ["Role", existing.data.role?.title], ["Manager", existing.data.manager?.fullName], ["Joining", formatDate(existing.data.joiningDate)]].map(([k, v]) => (
                    <div key={k}>
                      <dt className="text-xs text-muted-foreground">{k}</dt>
                      <dd className={cn("mt-0.5 font-medium", !v && "text-status-risk")}>{v ?? "Not set"}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-x-5 gap-y-4 sm:grid-cols-2">
              <Field label="Full name" required error={errors.fullName?.message}><Input className="h-10" autoComplete="off" {...register("fullName")} /></Field>
              <Field label="Work email" required error={errors.email?.message}><Input className="h-10" type="email" inputMode="email" autoComplete="off" {...register("email")} /></Field>
              <Field label="Personal email" error={errors.personalEmail?.message} hint="Used to send their portal invitation before day one."><Input className="h-10" type="email" inputMode="email" autoComplete="off" {...register("personalEmail")} /></Field>
              <Field label="Job title" required error={errors.jobTitle?.message}><Input className="h-10" autoComplete="off" {...register("jobTitle")} /></Field>
              <Field label="Department" required error={errors.departmentId?.message}>
                <NativeSelect {...register("departmentId")}>
                  <option value="">Select a department</option>
                  {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </NativeSelect>
              </Field>
              <Field label="Role" error={errors.roleId?.message} hint="Suggests the equipment, access and training on the next step.">
                <NativeSelect {...register("roleId")}>
                  <option value="">No role assigned</option>
                  {roleChoices.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
                </NativeSelect>
              </Field>
              <Field label="Manager" required error={errors.managerId?.message}>
                <NativeSelect {...register("managerId")}>
                  <option value="">Select a manager</option>
                  {people.map((p) => <option key={p.id} value={p.id}>{p.fullName} — {p.jobTitle}</option>)}
                </NativeSelect>
              </Field>
              <Field label="Location" required error={errors.location?.message}><Input className="h-10" autoComplete="off" list="wizard-locations" {...register("location")} /></Field>
              <Field label="Work arrangement" required error={errors.workMode?.message}>
                <NativeSelect {...register("workMode")}>{Object.entries(WORK_MODE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</NativeSelect>
              </Field>
              <Field label="Employment type" required error={errors.employmentType?.message}>
                <NativeSelect {...register("employmentType")}>{Object.entries(EMPLOYMENT_TYPE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</NativeSelect>
              </Field>
              <Field label="Joining date" required error={errors.joiningDate?.message} hint="Task due dates are calculated from this."><Input className="h-10" type="date" {...register("joiningDate")} /></Field>
              <datalist id="wizard-locations">{locations.map((l) => <option key={l} value={l} />)}</datalist>
            </div>
          )}
        </section>
      ) : null}

      {step === 1 ? (
        <section className="panel flex flex-col gap-5 p-5">
          <div>
            <h2 className="text-sm font-semibold">What does {summary.name} need?</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {requirements.length ? "Suggested from the role. Add or remove anything specific to this person." : "No role requirements were found. Add what this person needs."}
            </p>
          </div>
          {KINDS.map((kind) => (
            <RequirementGroup key={kind} kind={kind} items={requirements.filter((r) => r.kind === kind)} onAdd={(name) => setRequirements((rs) => (rs.some((r) => r.kind === kind && r.name.toLowerCase() === name.toLowerCase()) ? rs : [...rs, { kind, name }]))} onRemove={(name) => setRequirements((rs) => rs.filter((r) => !(r.kind === kind && r.name === name)))} />
          ))}
        </section>
      ) : null}

      {step === 2 ? (
        <section className="panel flex flex-col gap-5 p-5">
          <div>
            <h2 className="text-sm font-semibold">Choose a workflow template</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">Tasks are generated from the template as a draft. You can edit, add, remove and reassign them before anything is sent.</p>
          </div>
          {activeTemplates.length ? (
            <div role="radiogroup" aria-label="Workflow template" className="grid grid-cols-1 gap-3">
              {activeTemplates.map((t) => (
                <button key={t.id} type="button" role="radio" aria-checked={templateId === t.id} onClick={() => { setTemplateId(t.id); setFormError(null); }} className={cn("rounded-xl border p-4 text-left transition-colors duration-150", templateId === t.id ? "border-primary/60 bg-primary/5" : "hover:bg-accent/40")}>
                  <span className="flex items-start justify-between gap-3">
                    <span className="text-sm font-semibold">{t.name}</span>
                    {templateId === t.id ? <Check className="size-4 shrink-0 text-primary" aria-hidden /> : null}
                  </span>
                  {t.description ? <span className="mt-0.5 block text-sm text-muted-foreground">{t.description}</span> : null}
                  <span className="mt-2 block text-xs text-muted-foreground">
                    {t.taskCount} tasks · {t.criticalCount} critical · {t.ownerRoles.map((r) => OWNER_ROLE[r]).join(", ")}
                    {t.department ? ` · ${t.department} only` : ""}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="rounded-xl bg-muted/50 p-4 text-sm text-muted-foreground">
              There are no active onboarding templates. <Link href="/templates/new" className="font-medium text-foreground underline">Create one</Link> first.
            </p>
          )}
          <Field label="Notes for the people working on this" hint="Optional. Visible to everyone with a task.">
            <Textarea rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </section>
      ) : null}

      {step === 3 ? (
        <section className="panel flex flex-col gap-5 p-5">
          <div>
            <h2 className="text-sm font-semibold">Review</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">This creates a draft. Nobody is notified until you activate it.</p>
          </div>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
            {[
              ["Employee", `${summary.name}${mode === "new" ? " (new record)" : ""}`],
              ["Job title", summary.title],
              ["Department", summary.department ?? "Not set"],
              ["Manager", summary.manager ?? "Not set"],
              ["Joining date", summary.joining ? formatDate(summary.joining) : "Not set"],
              ["Workflow template", template ? `${template.name} (${template.taskCount} tasks)` : "Not chosen"],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="mt-0.5 text-sm font-medium">{v}</dd>
              </div>
            ))}
          </dl>
          {KINDS.map((kind) => {
            const items = requirements.filter((r) => r.kind === kind);
            return (
              <div key={kind}>
                <h3 className="text-xs text-muted-foreground">{REQUIREMENT_KIND[kind]}</h3>
                {items.length ? (
                  <ul className="mt-1.5 flex flex-wrap gap-1.5">{items.map((r) => <li key={r.name} className="inline-flex h-6 items-center rounded-full bg-muted px-2 text-xs font-medium">{r.name}</li>)}</ul>
                ) : (
                  <p className="mt-1 text-sm text-muted-foreground">None</p>
                )}
              </div>
            );
          })}
          {notes.trim() ? (
            <div>
              <h3 className="text-xs text-muted-foreground">Notes</h3>
              <p className="mt-1 text-sm whitespace-pre-wrap">{notes.trim()}</p>
            </div>
          ) : null}
        </section>
      ) : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        {step === 0 ? (
          <Button variant="outline" size="lg" className="h-10" nativeButton={false} render={<Link href="/onboarding" />}>
            Cancel
          </Button>
        ) : (
          <Button variant="outline" size="lg" className="h-10" disabled={create.isPending} onClick={() => { setFormError(null); setStep(step - 1); }}>
            <ArrowLeft aria-hidden />
            Back
          </Button>
        )}
        {step < 3 ? (
          <Button size="lg" className="h-10 sm:min-w-32" onClick={next} disabled={step === 0 && mode === "existing" && !!existingId && existing.isPending}>
            Continue
            <ArrowRight aria-hidden />
          </Button>
        ) : (
          <Button size="lg" className="h-10 sm:min-w-40" disabled={create.isPending} onClick={() => { setFormError(null); create.mutate(); }}>
            {create.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {create.isPending ? "Creating…" : "Create draft workflow"}
          </Button>
        )}
      </div>
    </div>
  );
}

function RequirementGroup({ kind, items, onAdd, onRemove }: { kind: RequirementKind; items: Requirement[]; onAdd: (name: string) => void; onRemove: (name: string) => void }) {
  const [text, setText] = useState("");
  const add = () => {
    const name = text.trim();
    if (name.length < 2) return;
    onAdd(name);
    setText("");
  };
  const label = REQUIREMENT_KIND[kind];
  return (
    <div>
      <h3 className="text-sm font-medium">{label}</h3>
      {items.length ? (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {items.map((r) => (
            <li key={r.name} className="inline-flex h-8 items-center gap-1 rounded-full bg-muted pr-1 pl-3 text-sm pointer-coarse:h-11">
              {r.name}
              <button type="button" aria-label={`Remove ${r.name}`} onClick={() => onRemove(r.name)} className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-background hover:text-foreground pointer-coarse:size-9">
                <X className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">None yet.</p>
      )}
      <div className="mt-2 flex max-w-sm gap-2">
        <Input
          className="h-10"
          aria-label={`Add ${label.toLowerCase()}`}
          placeholder={`Add ${label.toLowerCase()}`}
          maxLength={80}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button variant="outline" size="lg" className="h-10" onClick={add} disabled={text.trim().length < 2}>
          <Plus aria-hidden />
          Add
        </Button>
      </div>
    </div>
  );
}
