"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Loader2 } from "lucide-react";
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
import { api, ApiError, errorMessage } from "@/lib/api";
import { EMPLOYMENT_STATUS, EMPLOYMENT_TYPE, useEmployeeOptions, WORK_MODE, type EmployeeProfile } from "@/lib/employees";

const schema = z.object({
  fullName: z.string().trim().min(2, "Enter the full name."),
  email: z.email("Enter a valid email address."),
  personalEmail: z.union([z.literal(""), z.email("Enter a valid email address.")]),
  employeeCode: z.string().trim().max(20, "Keep this under 20 characters."),
  jobTitle: z.string().trim().min(2, "Enter a job title."),
  departmentId: z.string().min(1, "Choose a department."),
  roleId: z.string(),
  managerId: z.string(),
  employmentType: z.enum(["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"]),
  location: z.string().trim().min(2, "Enter a location."),
  workMode: z.enum(["ONSITE", "HYBRID", "REMOTE"]),
  joiningDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a joining date."),
  status: z.enum(["PRE_JOINING", "ACTIVE", "ON_NOTICE", "DEPARTED"]),
  skills: z.string(),
});
type Values = z.infer<typeof schema>;

const section = "panel grid grid-cols-1 gap-x-5 gap-y-4 p-5 sm:grid-cols-2";
const legend = "col-span-full mb-1 text-sm font-semibold";

/** Create or edit an employee. Pass `employee` to edit. */
export function EmployeeForm({ employee }: { employee?: EmployeeProfile }) {
  const router = useRouter();
  const qc = useQueryClient();
  const options = useEmployeeOptions();
  const [formError, setFormError] = useState<string | null>(null);
  const backHref = employee ? `/employees/${employee.id}` : "/employees";

  const {
    register,
    handleSubmit,
    setError,
    control,
    formState: { errors, isDirty },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      fullName: employee?.fullName ?? "",
      email: employee?.email ?? "",
      personalEmail: employee?.personalEmail ?? "",
      employeeCode: employee?.employeeCode ?? "",
      jobTitle: employee?.jobTitle ?? "",
      departmentId: employee?.departmentId ?? "",
      roleId: employee?.roleId ?? "",
      managerId: employee?.managerId ?? "",
      employmentType: (employee?.employmentType as Values["employmentType"]) ?? "FULL_TIME",
      location: employee?.location ?? "",
      workMode: (employee?.workMode as Values["workMode"]) ?? "HYBRID",
      joiningDate: employee?.joiningDate.slice(0, 10) ?? "",
      status: employee?.status ?? "PRE_JOINING",
      skills: employee?.skills.join(", ") ?? "",
    },
  });

  const departmentId = useWatch({ control, name: "departmentId" });

  const save = useMutation({
    mutationFn: (v: Values) =>
      api<{ id: string }>(employee ? `/employees/${employee.id}` : "/employees", {
        method: employee ? "PUT" : "POST",
        body: {
          ...v,
          employeeCode: v.employeeCode || undefined,
          skills: [...new Set(v.skills.split(",").map((s) => s.trim()).filter(Boolean))],
        },
      }),
    onSuccess: async ({ id }, v) => {
      // Only reached once the backend has confirmed the save.
      await qc.invalidateQueries({ queryKey: ["employees"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success(employee ? "Changes saved." : `${v.fullName} was added to the directory.`);
      router.push(`/employees/${id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.fields) {
        let focused = false;
        for (const [name, message] of Object.entries(err.fields)) {
          if (name in schema.shape) {
            setError(name as keyof Values, { message }, { shouldFocus: !focused });
            focused = true;
          }
        }
        setFormError(focused ? "Check the highlighted fields and try again." : err.message);
      } else {
        setFormError(errorMessage(err));
      }
    },
  });

  if (options.isPending) return <Skeleton className="h-[32rem] w-full rounded-2xl" />;
  if (options.error) return <div className="panel"><ErrorState message={errorMessage(options.error)} onRetry={() => options.refetch()} /></div>;

  const { departments, roles, people, locations } = options.data;
  // Roles for the chosen department first; roles without a department always apply.
  const roleChoices = roles.filter((r) => !departmentId || !r.departmentId || r.departmentId === departmentId);
  const managerChoices = people.filter((p) => p.id !== employee?.id);

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={handleSubmit((v) => {
        setFormError(null);
        save.mutate(v);
      }, () => setFormError(null))}
    >
      {formError ? (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {formError}
        </p>
      ) : null}

      <fieldset className={section}>
        <legend className="sr-only">Identity</legend>
        <p className={legend} aria-hidden>
          Identity
        </p>
        <Field label="Full name" required error={errors.fullName?.message}>
          <Input className="h-10" autoComplete="off" autoFocus={!employee} {...register("fullName")} />
        </Field>
        <Field label="Work email" required error={errors.email?.message}>
          <Input className="h-10" type="email" inputMode="email" autoComplete="off" {...register("email")} />
        </Field>
        <Field label="Personal email" error={errors.personalEmail?.message} hint="Where the portal invitation goes before they have a work mailbox.">
          <Input className="h-10" type="email" inputMode="email" autoComplete="off" {...register("personalEmail")} />
        </Field>
        <Field label="Employee ID" error={errors.employeeCode?.message} hint={employee ? undefined : "Leave blank to generate the next ID automatically."}>
          <Input className="h-10" autoComplete="off" {...register("employeeCode")} />
        </Field>
        <Field label="Skills" error={errors.skills?.message} hint="Separate with commas. Used later to suggest successors.">
          <Input className="h-10" autoComplete="off" placeholder="e.g. Payments, Go, Incident response" {...register("skills")} />
        </Field>
      </fieldset>

      <fieldset className={section}>
        <legend className="sr-only">Role and reporting</legend>
        <p className={legend} aria-hidden>
          Role and reporting
        </p>
        <Field label="Job title" required error={errors.jobTitle?.message}>
          <Input className="h-10" autoComplete="off" {...register("jobTitle")} />
        </Field>
        <Field label="Department" required error={errors.departmentId?.message}>
          <NativeSelect {...register("departmentId")}>
            <option value="">Select a department</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Role" error={errors.roleId?.message} hint="Sets the access, equipment and training this person needs.">
          <NativeSelect {...register("roleId")}>
            <option value="">No role assigned</option>
            {roleChoices.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Manager" error={errors.managerId?.message}>
          <NativeSelect {...register("managerId")}>
            <option value="">No manager</option>
            {managerChoices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.fullName} — {p.jobTitle}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </fieldset>

      <fieldset className={section}>
        <legend className="sr-only">Employment</legend>
        <p className={legend} aria-hidden>
          Employment
        </p>
        <Field label="Employment type" required error={errors.employmentType?.message}>
          <NativeSelect {...register("employmentType")}>
            {Object.entries(EMPLOYMENT_TYPE).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Status" required error={errors.status?.message}>
          <NativeSelect {...register("status")}>
            {Object.entries(EMPLOYMENT_STATUS).map(([value, meta]) => (
              <option key={value} value={value}>
                {meta.label}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Location" required error={errors.location?.message}>
          <Input className="h-10" autoComplete="off" list="employee-locations" {...register("location")} />
        </Field>
        <Field label="Work mode" required error={errors.workMode?.message}>
          <NativeSelect {...register("workMode")}>
            {Object.entries(WORK_MODE).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Joining date" required error={errors.joiningDate?.message}>
          <Input className="h-10" type="date" {...register("joiningDate")} />
        </Field>
        <datalist id="employee-locations">
          {locations.map((l) => (
            <option key={l} value={l} />
          ))}
        </datalist>
      </fieldset>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" size="lg" className="h-10" nativeButton={false} render={<Link href={backHref} />}>
          Cancel
        </Button>
        <Button type="submit" size="lg" className="h-10 sm:min-w-36" disabled={save.isPending || (!!employee && !isDirty)}>
          {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {save.isPending ? "Saving…" : employee ? "Save changes" : "Add employee"}
        </Button>
      </div>
    </form>
  );
}
