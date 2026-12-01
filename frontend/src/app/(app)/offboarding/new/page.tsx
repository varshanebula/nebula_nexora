import type { Metadata } from "next";
import { OffboardingWizard } from "@/components/offboarding/wizard";
import { PageHeader } from "@/components/shared/page-header";
import { RequirePermission } from "@/components/shared/require-permission";

export const metadata: Metadata = { title: "Start offboarding" };

export default function Page() {
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Start offboarding" description="See what the departure affects, then create the handover workflow." />
      <RequirePermission permission="transitions:create">
        <OffboardingWizard />
      </RequirePermission>
    </div>
  );
}
