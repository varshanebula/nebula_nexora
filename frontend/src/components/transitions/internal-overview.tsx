"use client";

import { ArrowLeftRight } from "lucide-react";
import Link from "next/link";
import { CaseOverview } from "@/components/transitions/case-overview";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/auth";

export function InternalOverview() {
  const canCreate = useCan("transitions:create");
  const start = canCreate ? (
    <Button size="lg" nativeButton={false} render={<Link href="/transitions/new" />}>
      <ArrowLeftRight aria-hidden />
      Start a move
    </Button>
  ) : null;
  return (
    <CaseOverview
      type="INTERNAL"
      title="Internal moves"
      description="Role, department, manager and location changes, and what each one affects."
      actions={start}
      empty={{ icon: ArrowLeftRight, title: "No internal moves yet", description: canCreate ? "Start a move to see its impact on responsibilities, access and training." : "Cases you have tasks on will appear here.", action: start ?? undefined }}
    />
  );
}
