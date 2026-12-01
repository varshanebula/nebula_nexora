"use client";

import { BellOff, CheckCheck, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { NotificationItem } from "@/components/app/notification-item";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { useMarkRead, useNotifications } from "@/lib/notifications";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 15;

export function NotificationsView() {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [page, setPage] = useState(1);
  const { data, error, isPending, refetch, isPlaceholderData } = useNotifications({ unread: unreadOnly, page, pageSize: PAGE_SIZE });
  const markRead = useMarkRead();
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  const filter = (value: boolean, label: string) => (
    <button
      type="button"
      aria-pressed={unreadOnly === value}
      onClick={() => {
        setUnreadOnly(value);
        setPage(1);
      }}
      className={cn(
        "h-8 rounded-lg px-3 text-sm font-medium transition-colors duration-150 pointer-coarse:h-11",
        unreadOnly === value ? "bg-accent text-foreground ring-1 ring-border" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Notifications"
        description={data ? (data.unreadCount ? `${data.unreadCount} unread` : "You're all caught up") : undefined}
        actions={
          <Button variant="outline" size="lg" disabled={!data?.unreadCount || markRead.isPending} onClick={() => markRead.mutate("all")}>
            <CheckCheck aria-hidden />
            Mark all read
          </Button>
        }
      />
      <div role="group" aria-label="Filter notifications" className="mb-3 flex gap-1">
        {filter(false, "All")}
        {filter(true, "Unread")}
      </div>

      <div className={cn("panel p-1.5 transition-opacity duration-150", isPlaceholderData && "opacity-60")}>
        {isPending ? (
          <div className="space-y-3 p-3">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        ) : error ? (
          <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={BellOff}
            title={unreadOnly ? "No unread notifications" : "No notifications yet"}
            description="You'll be told here when tasks are assigned, approvals are needed, or a transition is blocked."
          />
        ) : (
          <ul>
            {data.items.map((n) => (
              <li key={n.id}>
                <NotificationItem item={n} />
              </li>
            ))}
          </ul>
        )}
      </div>

      {data && pages > 1 ? (
        <nav aria-label="Pagination" className="mt-4 flex items-center justify-between">
          <p className="text-sm text-muted-foreground tabular-nums">
            Page {page} of {pages}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              <ChevronLeft aria-hidden />
              Previous
            </Button>
            <Button variant="outline" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
              Next
              <ChevronRight aria-hidden />
            </Button>
          </div>
        </nav>
      ) : null}
    </div>
  );
}
