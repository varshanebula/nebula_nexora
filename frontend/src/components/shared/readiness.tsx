"use client";

import { motion } from "framer-motion";
import { READINESS, type ReadinessStatus } from "@/lib/labels";
import { DURATION, EASE } from "@/lib/motion";
import { cn } from "@/lib/utils";

/** Status pill: colour + icon + text, so it never relies on colour alone. */
export function ReadinessBadge({ status, className }: { status: ReadinessStatus; className?: string }) {
  const meta = READINESS[status];
  const Icon = meta.icon;
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap",
        meta.bg,
        meta.text,
        className,
      )}
    >
      <Icon className="size-3.5" aria-hidden />
      {meta.label}
    </span>
  );
}

/** Readiness score bar. The fill animates from its previous value when the score changes. */
export function ReadinessBar({ score, status, label }: { score: number; status: ReadinessStatus; label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={score}
      className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
    >
      <motion.div
        className={cn("h-full origin-left rounded-full", READINESS[status].bar)}
        initial={{ scaleX: 0 }}
        animate={{ scaleX: score / 100 }}
        transition={{ duration: DURATION.page * 2, ease: EASE }}
      />
    </div>
  );
}
