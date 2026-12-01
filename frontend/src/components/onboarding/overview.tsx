"use client";

import { LayoutTemplate, UserPlus } from "lucide-react";
import Link from "next/link";
import { CaseOverview } from "@/components/transitions/case-overview";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/auth";

export function OnboardingOverview() {
  const canCreate = useCan("transitions:create");
  const start = canCreate ? (
    <Button size="lg" nativeButton={false} render={<Link href="/onboarding/new" />}>
      <UserPlus aria-hidden />
      Start onboarding
    </Button>
  ) : null;
  return (
    <CaseOverview
      type="ONBOARDING"
      title="Onboarding"
      description="Who is joining, and whether they will be ready to work on day one."
      actions={
        canCreate ? (
          <>
            <Button variant="outline" size="lg" nativeButton={false} render={<Link href="/templates" />}>
              <LayoutTemplate aria-hidden />
              Workflow templates
            </Button>
            {start}
          </>
        ) : null
      }
      empty={{
        icon: UserPlus,
        title: "No onboardings yet",
        description: canCreate ? "Start an onboarding to generate the workflow for a new joiner." : "Onboardings you have tasks on will appear here.",
        action: start ?? undefined,
      }}
    />
  );
}
