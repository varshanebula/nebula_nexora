import { cn } from "@/lib/utils";

/** NEXORA mark: two paths crossing — a person moving from one state to the next. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-8", className)} aria-hidden>
      <defs>
        <linearGradient id="nx-g" x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
          <stop stopColor="var(--lavender)" />
          <stop offset="1" stopColor="var(--electric)" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill="url(#nx-g)" opacity="0.16" />
      <path d="M10 22V10l12 12V10" fill="none" stroke="url(#nx-g)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Logo({ compact }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <LogoMark />
      {compact ? <span className="sr-only">NEXORA</span> : <span className="text-[0.95rem] font-semibold tracking-[0.14em]">NEXORA</span>}
    </span>
  );
}
