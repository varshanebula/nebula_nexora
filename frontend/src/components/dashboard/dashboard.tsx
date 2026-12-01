"use client";

import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { Sparkles, UserPlus, Users } from "lucide-react";
import Link from "next/link";
import { ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { useCan, useMe } from "@/lib/auth";
import { fadeUp, staggerContainer } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { PendingApprovals } from "./approvals";
import { HeadlineStats, MyTasks, NeedsAttention, Pipeline, ReadinessOverview, RecentActivity, Timeline } from "./sections";
import type { DashboardData } from "./types";

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

function summary(s: DashboardData["stats"]): string {
  if (s.activeTransitions === 0) return "There are no active transitions right now.";
  const parts = [`${s.activeTransitions} active transition${s.activeTransitions === 1 ? "" : "s"}`];
  if (s.blocked) parts.push(`${s.blocked} blocked`);
  if (s.atRisk) parts.push(`${s.atRisk} at risk`);
  if (!s.blocked && !s.atRisk) parts.push("all on track");
  return `${parts.join(", ")}.`;
}

export function Dashboard() {
  const me = useMe();
  const canApprove = useCan("transitions:approve");
  const canStart = useCan("transitions:create");
  const showDirectory = me.data && me.data.user.systemRole !== "EMPLOYEE";
  const { data, error, isPending, refetch } = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => api<DashboardData>("/dashboard"),
    refetchInterval: 120_000,
  });

  const firstName = me.data?.user.name.split(" ")[0];

  return (
    <div className="flex flex-col gap-6">
      {/* Welcome header + quick actions */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">
            {new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long" }).format(new Date())}
            {me.data ? ` · ${me.data.organization.name}` : ""}
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-balance">
            {greeting()}
            {firstName ? `, ${firstName}` : ""}
          </h1>
          <p className="mt-1 min-h-5 text-sm text-muted-foreground">{data ? summary(data.stats) : ""}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {showDirectory ? (
            <Button variant="outline" size="lg" nativeButton={false} render={<Link href="/employees" />}>
              <Users aria-hidden />
              Employee directory
            </Button>
          ) : null}
          {me.data?.user.systemRole === "EMPLOYEE" ? (
            <Button size="lg" nativeButton={false} render={<Link href="/portal" />}>
              <Sparkles aria-hidden />
              My workspace
            </Button>
          ) : null}
          {canStart ? (
            <Button size="lg" nativeButton={false} render={<Link href="/onboarding/new" />}>
              <UserPlus aria-hidden />
              Start onboarding
            </Button>
          ) : null}
        </div>
      </div>

      {isPending ? (
        <DashboardSkeleton />
      ) : error ? (
        <div className="panel">
          <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
        </div>
      ) : (
        <motion.div variants={staggerContainer} initial="hidden" animate="show" className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-12">
          <motion.div variants={fadeUp} className="lg:col-span-12">
            <HeadlineStats stats={data.stats} />
          </motion.div>
          <motion.div variants={fadeUp} className="lg:col-span-8">
            <ReadinessOverview readiness={data.readiness} />
          </motion.div>
          <motion.div variants={fadeUp} className="lg:col-span-4">
            <NeedsAttention issues={data.issues} />
          </motion.div>
          <motion.div variants={fadeUp} className={cn("grid", canApprove ? "lg:col-span-4" : "lg:col-span-6")}>
            <Timeline timeline={data.timeline} horizonDays={data.horizonDays} />
          </motion.div>
          {canApprove ? (
            <motion.div variants={fadeUp} className="grid lg:col-span-4">
              <PendingApprovals approvals={data.approvals} />
            </motion.div>
          ) : null}
          <motion.div variants={fadeUp} className={cn("grid", canApprove ? "lg:col-span-4" : "lg:col-span-6")}>
            <Pipeline stats={data.stats} horizonDays={data.horizonDays} />
          </motion.div>
          <motion.div variants={fadeUp} className="grid lg:col-span-7">
            <RecentActivity activity={data.activity} />
          </motion.div>
          <motion.div variants={fadeUp} className="grid lg:col-span-5">
            <MyTasks tasks={data.myTasks} />
          </motion.div>
        </motion.div>
      )}
    </div>
  );
}

/** Mirrors the real layout so nothing jumps when data arrives. */
function DashboardSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12" aria-busy aria-label="Loading dashboard">
      <Skeleton className="h-28 rounded-2xl lg:col-span-12" />
      <Skeleton className="h-96 rounded-2xl lg:col-span-8" />
      <Skeleton className="h-96 rounded-2xl lg:col-span-4" />
      <Skeleton className="h-64 rounded-2xl lg:col-span-4" />
      <Skeleton className="h-64 rounded-2xl lg:col-span-4" />
      <Skeleton className="h-64 rounded-2xl lg:col-span-4" />
    </div>
  );
}
