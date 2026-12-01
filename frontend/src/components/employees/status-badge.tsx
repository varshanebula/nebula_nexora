import { EMPLOYMENT_STATUS, type EmploymentStatus } from "@/lib/employees";
import { cn } from "@/lib/utils";

export function EmploymentStatusBadge({ status, className }: { status: EmploymentStatus; className?: string }) {
  const meta = EMPLOYMENT_STATUS[status];
  return (
    <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap", meta.className, className)}>
      {meta.label}
    </span>
  );
}
