import type { Metadata } from "next";
import { OnboardingWizard } from "@/components/onboarding/wizard";
import { PageHeader } from "@/components/shared/page-header";
import { RequirePermission } from "@/components/shared/require-permission";

export const metadata: Metadata = { title: "Start onboarding" };

export default function Page() {
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Start onboarding" description="Four short steps. You review every task before anyone is notified." />
      <RequirePermission permission="transitions:create">
        <OnboardingWizard />
      </RequirePermission>
    </div>
  );
}
