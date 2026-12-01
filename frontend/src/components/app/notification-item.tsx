"use client";

import { Bell } from "lucide-react";
import { useRouter } from "next/navigation";
import { timeAgo } from "@/lib/format";
import { NOTIFICATION_ICON, useMarkRead, type Notification } from "@/lib/notifications";
import { cn } from "@/lib/utils";

/** One notification row. Opening it marks it read and goes to the related record. */
export function NotificationItem({ item, onOpen }: { item: Notification; onOpen?: () => void }) {
  const router = useRouter();
  const markRead = useMarkRead();
  const Icon = NOTIFICATION_ICON[item.type] ?? Bell;
  const unread = !item.readAt;
  const urgent = item.type === "TRANSITION_BLOCKED" || item.type === "TASK_OVERDUE";

  return (
    <button
      type="button"
      onClick={() => {
        if (unread) markRead.mutate(item.id);
        onOpen?.();
        if (item.link) router.push(item.link);
      }}
      className="flex w-full items-start gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors duration-150 hover:bg-accent/70"
    >
      <span
        className={cn(
          "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full",
          urgent ? "bg-status-blocked/12 text-status-blocked" : "bg-muted text-muted-foreground",
        )}
      >
        <Icon className="size-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("block text-sm", unread ? "font-semibold" : "font-medium text-muted-foreground")}>{item.title}</span>
        {item.body ? <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{item.body}</span> : null}
        <span className="mt-1 block text-xs text-muted-foreground">{timeAgo(item.createdAt)}</span>
      </span>
      {unread ? (
        <span className="mt-2 size-2 shrink-0 rounded-full bg-primary">
          <span className="sr-only">Unread</span>
        </span>
      ) : null}
    </button>
  );
}
