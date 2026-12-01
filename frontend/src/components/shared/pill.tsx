import { TONE, type Tone } from "@/lib/workplace";
import { cn } from "@/lib/utils";

/** A small status label. The words carry the meaning; the colour only reinforces it. */
export function Pill({ tone = "muted", children, className }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  return <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap", TONE[tone], className)}>{children}</span>;
}
