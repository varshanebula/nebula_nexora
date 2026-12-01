"use client";

import { Skeleton } from "@/components/ui/skeleton";
import { EmployeePortal } from "./portal";
import { TransitionView, useMyTransition } from "./transition-view";

/** One place for an employee's own transitions. Shows whichever they are in. */
export function Workspace() {
  const mine = useMyTransition();
  if (mine.isPending) return <Skeleton className="mx-auto h-64 w-full max-w-5xl rounded-2xl" />;
  const transition = mine.data?.transition ?? null;
  return (
    <div className="flex flex-col gap-8">
      {transition ? <TransitionView t={transition} /> : null}
      {/* The onboarding view explains itself when there is nothing at all to show. */}
      <EmployeePortal quietWhenEmpty={!!transition} />
    </div>
  );
}
