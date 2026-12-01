import type { Metadata } from "next";
import { EmployeeForm } from "@/components/employees/employee-form";
import { RequirePermission } from "@/components/shared/require-permission";
import { PageHeader } from "@/components/shared/page-header";

export const metadata: Metadata = { title: "Add employee" };

export default function NewEmployeePage() {
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Add employee" description="Create the employee record. You can start their onboarding afterwards." />
      <RequirePermission permission="employees:create">
        <EmployeeForm />
      </RequirePermission>
    </div>
  );
}
