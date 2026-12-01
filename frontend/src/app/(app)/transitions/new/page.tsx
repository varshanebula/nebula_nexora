import type { Metadata } from "next";
import { InternalWizard } from "@/components/transitions/internal-wizard";
import { PageHeader } from "@/components/shared/page-header";
import { RequirePermission } from "@/components/shared/require-permission";

export const metadata: Metadata = { title: "Start an internal move" };

export default function Page() {
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Start an internal move" description="Set what changes and see the impact before anything is created." />
      <RequirePermission permission="transitions:create">
        <InternalWizard />
      </RequirePermission>
    </div>
  );
}
