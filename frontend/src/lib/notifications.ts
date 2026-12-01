"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  Banknote,
  LifeBuoy,
  ScrollText,
  ShieldAlert,
  ReceiptText,
  Target,
  BookOpenCheck,
  CalendarClock,
  Clock,
  Palmtree,
  Timer,
  ClipboardList,
  FileSearch,
  OctagonX,
  ShieldCheck,
  TimerOff,
  UserMinus,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { api, errorMessage } from "./api";

export interface Notification {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationPage {
  items: Notification[];
  total: number;
  page: number;
  pageSize: number;
  unreadCount: number;
}

export const NOTIFICATION_ICON: Record<string, LucideIcon> = {
  TASK_ASSIGNED: ClipboardList,
  TASK_DUE_SOON: CalendarClock,
  TASK_OVERDUE: TimerOff,
  TRANSITION_CREATED: ArrowLeftRight,
  TRANSITION_BLOCKED: OctagonX,
  APPROVAL_REQUIRED: ShieldCheck,
  DOCUMENT_REVIEW_REQUIRED: FileSearch,
  KNOWLEDGE_VALIDATION_REQUIRED: BookOpenCheck,
  RESPONSIBILITY_REASSIGNED: ArrowLeftRight,
  EMPLOYEE_JOINING_SOON: UserPlus,
  DEPARTURE_APPROACHING: UserMinus,
  LEAVE_REQUESTED: Palmtree,
  LEAVE_DECIDED: Palmtree,
  ATTENDANCE_CORRECTION: Clock,
  TIMESHEET_SUBMITTED: Timer,
  TIMESHEET_DECIDED: Timer,
  PAYROLL_APPROVAL: Banknote,
  PAYSLIP_AVAILABLE: Banknote,
  EXPENSE_SUBMITTED: ReceiptText,
  EXPENSE_DECIDED: ReceiptText,
  HELPDESK_TICKET: LifeBuoy,
  HELPDESK_REPLY: LifeBuoy,
  REVIEW_DUE: Target,
  REVIEW_SHARED: Target,
  POLICY_PUBLISHED: ScrollText,
  SECURITY_ALERT: ShieldAlert,
};

export function useNotifications(params: { unread?: boolean; page?: number; pageSize?: number }) {
  return useQuery({
    queryKey: ["notifications", params],
    queryFn: () =>
      api<NotificationPage>("/notifications", {
        query: { unread: params.unread ? "true" : undefined, page: params.page, pageSize: params.pageSize },
      }),
    // Keep the previous page visible while the next one loads.
    placeholderData: (prev) => prev,
    // Light polling keeps the bell current without a websocket.
    refetchInterval: 60_000,
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string | "all") => api(id === "all" ? "/notifications/read-all" : `/notifications/${id}/read`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["notifications"] }),
    onError: (err) => toast.error(errorMessage(err)),
  });
}
