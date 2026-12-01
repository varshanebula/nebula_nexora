"use client";

import { useParams } from "next/navigation";
import { PageHeader } from "@/components/shared/page-header";
import { RequirePermission } from "@/components/shared/require-permission";
import { ErrorState } from "@/components/shared/states";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { useEmployee } from "@/lib/employees";
import { EmployeeForm } from "./employee-form";

export function EditEmployee() {
  const { id } = useParams<{ id: string }>();
  const { data, error, isPending, refetch } = useEmployee(id);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={data ? `Edit ${data.fullName}` : "Edit employee"} description="Changes are recorded in the employee's activity history." />
      {isPending ? (
        <Skeleton className="h-[32rem] w-full rounded-2xl" />
      ) : error ? (
        <div className="panel">
          <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
        </div>
      ) : (
        // Keyed so the form resets if the record is reloaded with newer data.
        <RequirePermission permission="employees:update">
          <EmployeeForm key={data.updatedAt} employee={data} />
        </RequirePermission>
      )}
    </div>
  );
}
