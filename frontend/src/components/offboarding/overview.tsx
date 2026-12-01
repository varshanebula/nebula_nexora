"use client";

import { UserMinus } from "lucide-react";
import Link from "next/link";
import { CaseOverview } from "@/components/transitions/case-overview";
import { Button } from "@/components/ui/button";
import { Resignations } from "@/components/people/resignation";
import { useCan } from "@/lib/auth";

export function OffboardingOverview() {
  const canCreate = useCan("transitions:create");
  const start = canCreate ? (
    <Button size="lg" nativeButton={false} render={<Link href="/offboarding/new" />}>
      <UserMinus aria-hidden />
      Start offboarding
    </Button>
  ) : null;
  return (
    <CaseOverview
      type="OFFBOARDING"
      title="Offboarding"
      description="Who is leaving, and whether their work, access and assets are handed over."
      actions={start}
      // Resignations people have submitted: the usual way an offboarding starts.
      banner={<Resignations />}
      empty={{ icon: UserMinus, title: "No offboardings yet", description: canCreate ? "Start an offboarding to see what the departure affects." : "Cases you have tasks on will appear here.", action: start ?? undefined }}
    />
  );
}
