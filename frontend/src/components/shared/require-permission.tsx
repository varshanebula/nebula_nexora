"use client";

import { ArrowLeft, Lock } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/lib/auth";
import { EmptyState } from "./states";

/**
 * Hides a page from users who lack a capability, with a clear explanation.
 * Convenience only — the API refuses the action regardless.
 */
export function RequirePermission({ permission, children }: { permission: string; children: React.ReactNode }) {
  const { data, isPending } = useMe();
  if (isPending) return <Skeleton className="h-64 w-full rounded-2xl" />;
  if (data?.user.permissions.includes(permission)) return children;
  return (
    <div className="panel">
      <EmptyState
        icon={Lock}
        title="You don't have access to this page"
        description="Your role can't perform this action. Ask a People Operations administrator if you need it."
        action={
          <Button variant="outline" nativeButton={false} render={<Link href="/dashboard" />}>
            <ArrowLeft aria-hidden />
            Back to dashboard
          </Button>
        }
      />
    </div>
  );
}
