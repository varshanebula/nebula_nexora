"use client";

import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMyTransition } from "@/components/portal/transition-view";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { DURATION, EASE } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { Logo } from "./logo";
import { isActive, visibleFor } from "./nav";

/** Navigation links. Shared by the desktop sidebar and the mobile drawer; both scroll when the list is long. */
export function NavLinks({ collapsed, onNavigate, layoutId }: { collapsed?: boolean; onNavigate?: () => void; layoutId: string }) {
  const pathname = usePathname();
  const me = useMe().data;
  const role = me?.user.systemRole;
  const inTransition = !!useMyTransition().data?.transition;
  // Their own onboarding stays reachable after a role change. Same query as the workspace page.
  const onboarded = !!useQuery({ queryKey: ["portal"], queryFn: () => api<{ onboarding: unknown }>("/portal"), staleTime: 5 * 60_000 }).data?.onboarding;
  // Role, what the person has of their own, and which modules the organisation uses.
  const items = visibleFor(role, inTransition || onboarded, me?.modules);

  return (
    <nav aria-label="Main" className="flex flex-col gap-1">
      {items.map((item) => {
        const active = isActive(pathname, item.href);
        const link = (
          <Link
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            aria-label={collapsed ? item.label : undefined}
            className={cn(
              "relative flex h-10 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors duration-150 pointer-coarse:h-11",
              collapsed && "justify-center px-0",
              active ? "text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            {active ? (
              // The highlight slides between items instead of blinking.
              <motion.span
                layoutId={layoutId}
                className="absolute inset-0 rounded-lg bg-accent ring-1 ring-border"
                transition={{ duration: DURATION.ui, ease: EASE }}
              />
            ) : null}
            <item.icon className={cn("relative size-[1.125rem] shrink-0", active && "text-primary")} aria-hidden />
            {collapsed ? null : <span className="relative truncate">{item.label}</span>}
          </Link>
        );
        return collapsed ? (
          <Tooltip key={item.href}>
            <TooltipTrigger render={link} />
            <TooltipContent side="right">{item.label}</TooltipContent>
          </Tooltip>
        ) : (
          <div key={item.href}>{link}</div>
        );
      })}
    </nav>
  );
}

export function Sidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const Toggle = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <aside
      className={cn(
        "print:hidden glass sticky top-3 z-30 m-3 mr-0 hidden h-[calc(100dvh-1.5rem)] shrink-0 flex-col rounded-2xl p-3 transition-[width] duration-200 ease-out-soft lg:flex",
        collapsed ? "w-[4.25rem]" : "w-60",
      )}
    >
      <Link href="/dashboard" className={cn("mb-5 flex h-10 items-center rounded-lg", collapsed ? "justify-center" : "px-2")}>
        <Logo compact={collapsed} />
      </Link>
      <div className="-mr-1.5 min-h-0 flex-1 overflow-y-auto pr-1.5 [scrollbar-width:thin]">
        <NavLinks collapsed={collapsed} layoutId="nav-active-desktop" />
      </div>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        className={cn(
          "mt-2 flex h-10 shrink-0 items-center gap-3 rounded-lg px-3 text-sm text-muted-foreground transition-colors duration-150 hover:bg-accent/60 hover:text-foreground",
          collapsed && "justify-center px-0",
        )}
      >
        <Toggle className="size-[1.125rem] shrink-0" aria-hidden />
        {collapsed ? null : <span>Collapse</span>}
      </button>
    </aside>
  );
}
