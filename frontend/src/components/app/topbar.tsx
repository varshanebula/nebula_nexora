"use client";

import { useMutation } from "@tanstack/react-query";
import { ArrowLeftRight, Bell, BellOff, FlaskConical, LogOut, Menu, Moon, Plus, Sun, UserMinus, UserPlus, UserRoundPlus } from "lucide-react";
import Link from "next/link";
import { useTheme } from "next-themes";
import { useState } from "react";
import { toast } from "sonner";
import { AssistantButton } from "@/components/ai/assistant";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { EmptyState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, errorMessage } from "@/lib/api";
import { ROLE_LABEL, useCan, useMe } from "@/lib/auth";
import { useMarkRead, useNotifications } from "@/lib/notifications";
import { NotificationItem } from "./notification-item";
import { GlobalSearch } from "./search";

function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  // The theme is only known in the browser, so the icon is chosen with CSS
  // (the .dark class) rather than state — no flash and no hydration mismatch.
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button variant="ghost" size="icon-lg" aria-label="Switch between dark and light theme" onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")} />}
      >
        <Sun className="hidden dark:block" aria-hidden />
        <Moon className="dark:hidden" aria-hidden />
      </TooltipTrigger>
      <TooltipContent>Switch theme</TooltipContent>
    </Tooltip>
  );
}

function QuickCreate() {
  const canCreateEmployee = useCan("employees:create");
  const canCreateTransition = useCan("transitions:create");
  // Only actions the user can actually perform are offered.
  if (!canCreateEmployee && !canCreateTransition) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="lg" className="px-3" />}>
        <Plus aria-hidden />
        <span className="hidden sm:inline">New</span>
        <span className="sr-only sm:hidden">Create new</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="glass w-48">
        {canCreateTransition ? (
          <DropdownMenuItem render={<Link href="/onboarding/new" />} className="min-h-9">
            <UserPlus aria-hidden />
            Onboarding
          </DropdownMenuItem>
        ) : null}
        {canCreateTransition ? (
          <>
            <DropdownMenuItem render={<Link href="/transitions/new" />} className="min-h-9">
              <ArrowLeftRight aria-hidden />
              Internal move
            </DropdownMenuItem>
            <DropdownMenuItem render={<Link href="/offboarding/new" />} className="min-h-9">
              <UserMinus aria-hidden />
              Offboarding
            </DropdownMenuItem>
          </>
        ) : null}
        {canCreateEmployee ? (
          <DropdownMenuItem render={<Link href="/employees/new" />} className="min-h-9">
            <UserRoundPlus aria-hidden />
            Employee
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function NotificationsMenu() {
  const [open, setOpen] = useState(false);
  const { data, isPending, error } = useNotifications({ pageSize: 6 });
  const markRead = useMarkRead();
  const unread = data?.unreadCount ?? 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<Button variant="ghost" size="icon-lg" className="relative" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} />}
      >
        <Bell aria-hidden />
        {unread > 0 ? (
          <span className="absolute top-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[0.625rem] font-semibold text-primary-foreground tabular-nums">
            {unread > 9 ? "9+" : unread}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={10} className="glass w-[min(24rem,calc(100vw-1.5rem))] gap-0 rounded-xl p-0">
        <div className="flex items-center justify-between px-4 pt-3 pb-2">
          <p className="text-sm font-semibold">Notifications</p>
          <Button variant="ghost" size="sm" disabled={unread === 0 || markRead.isPending} onClick={() => markRead.mutate("all")}>
            Mark all read
          </Button>
        </div>
        <div className="max-h-[min(26rem,60dvh)] overflow-y-auto px-1.5">
          {isPending ? (
            <div className="space-y-3 p-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : error ? (
            <p role="alert" className="px-3 py-6 text-sm text-muted-foreground">
              {errorMessage(error)}
            </p>
          ) : data.items.length === 0 ? (
            <EmptyState compact icon={BellOff} title="You're all caught up" description="Task, approval and transition updates will appear here." />
          ) : (
            data.items.map((n) => <NotificationItem key={n.id} item={n} onOpen={() => setOpen(false)} />)
          )}
        </div>
        <div className="border-t p-1.5">
          <Button variant="ghost" className="w-full" render={<Link href="/notifications" />} onClick={() => setOpen(false)} nativeButton={false}>
            View all notifications
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function UserMenu() {
  const { data } = useMe();
  const logout = useMutation({
    mutationFn: () => api("/auth/logout", { method: "POST" }),
    // Deliberate full reload: it clears every cached record from memory on sign-out.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    onSuccess: () => window.location.assign("/login"),
    onError: (err) => toast.error(errorMessage(err)),
  });
  if (!data) return <Skeleton className="size-9 rounded-full" />;
  const { user } = data;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Account menu for ${user.name}`}
        className="flex h-10 items-center gap-2.5 rounded-xl pr-2 pl-1 transition-colors duration-150 outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11"
      >
        <PersonAvatar name={user.name} src={user.avatarUrl} />
        <span className="hidden min-w-0 text-left xl:block">
          <span className="block max-w-36 truncate text-sm leading-tight font-medium">{user.name}</span>
          <span className="block max-w-36 truncate text-xs leading-tight text-muted-foreground">{user.jobTitle ?? ROLE_LABEL[user.systemRole]}</span>
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={10} className="glass w-60">
        <div className="px-2 py-2">
          <p className="truncate text-sm font-medium">{user.name}</p>
          <p className="truncate text-xs text-muted-foreground">{user.email}</p>
          <p className="mt-1.5 inline-flex rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{ROLE_LABEL[user.systemRole]}</p>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="min-h-9" disabled={logout.isPending} onClick={() => logout.mutate()}>
          <LogOut aria-hidden />
          {logout.isPending ? "Signing out…" : "Sign out"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Topbar({ onOpenNav }: { onOpenNav: () => void }) {
  const { data } = useMe();
  return (
    <header className="glass sticky top-3 z-40 mx-3 mt-3 flex h-14 items-center gap-2 rounded-2xl px-2 sm:px-3 print:hidden">
      <Button variant="ghost" size="icon-lg" className="lg:hidden" aria-label="Open navigation" onClick={onOpenNav}>
        <Menu aria-hidden />
      </Button>
      <GlobalSearch />
      <div className="ml-auto flex items-center gap-1">
        {data?.organization.isDemo ? (
          <Tooltip>
            <TooltipTrigger
              render={<span tabIndex={0} className="mr-1 hidden h-7 items-center gap-1.5 rounded-full border border-status-risk/30 bg-status-risk/10 px-2.5 text-xs font-medium text-status-risk sm:inline-flex" />}
            >
              <FlaskConical className="size-3.5" aria-hidden />
              Demo data
            </TooltipTrigger>
            <TooltipContent>{data.organization.name} is a fictional company seeded for demonstration.</TooltipContent>
          </Tooltip>
        ) : null}
        <QuickCreate />
        <AssistantButton />
        <ThemeToggle />
        <NotificationsMenu />
        <UserMenu />
      </div>
    </header>
  );
}
