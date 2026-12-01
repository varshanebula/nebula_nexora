"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CalendarDays, CalendarPlus, Check, CircleAlert, Inbox, Loader2, Palmtree, PartyPopper, Users, X } from "lucide-react";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ConfirmDialog, ReasonDialog } from "@/components/shared/dialogs";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import { formatDate, formatWeekday, timeAgo } from "@/lib/format";
import { REQUEST_STATUS, dateRange, days, isoDay, useLinkedTab, useTimeAction, type Balance, type Holiday, type LeaveRequest, type RequestStatus, type WorkPolicy } from "@/lib/time";
import { cn } from "@/lib/utils";
import { LeaveSetup } from "./setup";

interface MyLeave {
  linked: boolean;
  year: number;
  today: string;
  canApprove: boolean;
  canManage: boolean;
  canRequest?: boolean;
  policy: WorkPolicy;
  balances: Balance[];
  requests: LeaveRequest[];
  holidays: Holiday[];
}

export const TAB_CLASS = "h-10 flex-none rounded-none px-3 data-active:text-foreground data-active:shadow-[inset_0_-2px_0_var(--primary)]! pointer-coarse:h-11";

export function StatusPill({ status }: { status: RequestStatus }) {
  const meta = REQUEST_STATUS[status];
  return <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap", meta.className)}>{meta.label}</span>;
}

export function Leave() {
  const linked = useLinkedTab();
  const [chosen, setChosen] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["leave", "me"], queryFn: () => api<MyLeave>("/leave/me") });

  if (isPending) return <><PageHeader title="Leave" /><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 rounded-2xl" />)}</div></>;
  if (error) return <><PageHeader title="Leave" /><div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;

  const tabs = [
    { value: "mine", label: "My leave", show: true },
    { value: "approvals", label: "Approvals", show: data.canApprove },
    { value: "calendar", label: "Who's off", show: true },
    { value: "setup", label: "Setup", show: data.canManage },
  ].filter((t) => t.show);
  const tab = chosen ?? (tabs.some((t) => t.value === linked) ? linked! : "mine");

  return (
    <>
      <PageHeader
        title="Leave"
        description={`Balances and requests for ${data.year}.`}
        actions={
          data.linked && data.canRequest ? (
            <Button onClick={() => setRequesting(true)}>
              <CalendarPlus aria-hidden />
              Request leave
            </Button>
          ) : null
        }
      />
      <Tabs value={tab} onValueChange={(v) => setChosen(String(v))} className="gap-5">
        <div className="overflow-x-auto">
          <TabsList variant="line" className="h-10 gap-1 border-b">
            {tabs.map((t) => <TabsTrigger key={t.value} value={t.value} className={TAB_CLASS}>{t.label}</TabsTrigger>)}
          </TabsList>
        </div>
        <TabsContent value="mine"><Mine data={data} onRequest={() => setRequesting(true)} /></TabsContent>
        {data.canApprove ? <TabsContent value="approvals"><Approvals /></TabsContent> : null}
        <TabsContent value="calendar"><WhoIsOff today={data.today} canSeeOthers={data.canApprove} /></TabsContent>
        {data.canManage ? <TabsContent value="setup"><LeaveSetup year={data.year} /></TabsContent> : null}
      </Tabs>
      {data.linked ? <RequestDialog open={requesting} onClose={() => setRequesting(false)} balances={data.balances} /> : null}
    </>
  );
}

// ── My leave ──

function Mine({ data, onRequest }: { data: MyLeave; onRequest: () => void }) {
  const [cancelling, setCancelling] = useState<LeaveRequest | null>(null);
  const cancel = useTimeAction((id: string) => api(`/leave/requests/${id}/cancel`, { method: "POST", body: {} }), "Leave cancelled.");
  if (!data.linked) return <div className="panel"><EmptyState icon={Palmtree} title="This login has no leave" description="Leave belongs to an employee record, and this account is not linked to one." /></div>;

  return (
    <div className="flex flex-col gap-5">
      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {data.balances.map((b) => (
          <li key={b.leaveTypeId} className="panel p-5">
            <p className="text-xs font-medium text-muted-foreground">{b.name}</p>
            {b.tracksBalance ? (
              <>
                <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">
                  {b.available}
                  <span className="ml-1 text-sm font-medium text-muted-foreground">available</span>
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {b.taken} taken{b.pending ? ` · ${b.pending} awaiting approval` : ""}
                  {b.carried ? ` · ${b.carried} carried over` : ""}
                </p>
              </>
            ) : (
              <>
                <p className="mt-1 text-lg font-semibold">No limit</p>
                <p className="mt-1 text-xs text-muted-foreground">{b.isPaid ? "Paid" : "Unpaid"}, by approval{b.taken ? ` · ${b.taken} taken` : ""}</p>
              </>
            )}
          </li>
        ))}
      </ul>

      <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-3">
        <Panel title="My requests" className="lg:col-span-2" bodyClassName="px-0 pb-0">
          {data.requests.length ? (
            <ul className="divide-y">
              {data.requests.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{dateRange(r)}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {r.type.name} · {days(r.days)}
                      {r.decidedBy ? ` · ${r.status === "APPROVED" ? "approved" : "decided"} by ${r.decidedBy}` : ""}
                    </p>
                    {r.decisionNote ? <p className="mt-1 text-xs text-muted-foreground">“{r.decisionNote}”</p> : null}
                  </div>
                  <StatusPill status={r.status} />
                  {r.can.cancel ? (
                    <Button size="sm" variant="ghost" onClick={() => setCancelling(r)}>
                      Cancel
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState compact icon={Palmtree} title="No leave requested yet" description="Requests you make appear here with their status." action={data.canRequest ? <Button variant="outline" onClick={onRequest}>Request leave</Button> : undefined} />
          )}
        </Panel>
        <Panel title="Upcoming holidays" description="For your location">
          <HolidayList items={data.holidays} />
        </Panel>
      </div>
      <ConfirmDialog
        open={!!cancelling}
        onClose={() => setCancelling(null)}
        title="Cancel this leave?"
        description={cancelling ? `${cancelling.type.name}, ${dateRange(cancelling)}.${cancelling.status === "APPROVED" ? ` The ${days(cancelling.days)} go back to your balance.` : ""}` : undefined}
        confirmLabel="Cancel leave"
        destructive
        pending={cancel.isPending}
        onConfirm={() => cancel.mutate(cancelling!.id, { onSuccess: () => setCancelling(null) })}
      />
    </div>
  );
}

export function HolidayList({ items, onRemove }: { items: Holiday[]; onRemove?: (h: Holiday) => void }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">No holidays are listed.</p>;
  return (
    <ul className="flex flex-col gap-3">
      {items.map((h) => (
        <li key={`${h.date}-${h.location}`} className="flex items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><PartyPopper className="size-4" aria-hidden /></span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{h.name}</p>
            <p className="text-xs text-muted-foreground">{formatWeekday(h.date)}, {formatDate(h.date)}{h.location ? ` · ${h.location} only` : ""}</p>
          </div>
          {onRemove ? <Button size="icon-sm" variant="ghost" aria-label={`Remove ${h.name}`} onClick={() => onRemove(h)}><X aria-hidden /></Button> : null}
        </li>
      ))}
    </ul>
  );
}

// ── Request ──

interface Preview {
  days: number;
  available: number | null;
  after: number | null;
  problem: string | null;
}

function RequestDialog({ open, onClose, balances }: { open: boolean; onClose: () => void; balances: Balance[] }) {
  const blank = { leaveTypeId: balances[0]?.leaveTypeId ?? "", startDate: "", endDate: "", startHalf: false, endHalf: false, reason: "" };
  const [form, setForm] = useState(blank);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) { setForm(blank); setErrors({}); }
  }
  const type = balances.find((b) => b.leaveTypeId === form.leaveTypeId);
  const single = form.startDate !== "" && form.startDate === form.endDate;
  const ready = !!form.leaveTypeId && !!form.startDate && !!form.endDate && form.endDate >= form.startDate;
  const body = { ...form, endHalf: single ? false : form.endHalf, reason: form.reason.trim() || undefined };
  // Ask the server what this would cost, so the number shown is the number charged.
  const preview = useQuery({ queryKey: ["leave", "preview", body], queryFn: () => api<Preview>("/leave/preview", { method: "POST", body }), enabled: open && ready, placeholderData: keepPreviousData, retry: false });
  const submit = useTimeAction(() => api<LeaveRequest>("/leave/requests", { method: "POST", body }), "Leave requested. Your approver has been notified.");
  const set = (patch: Partial<typeof form>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  const previewFields = preview.error instanceof ApiError ? (preview.error.fields ?? {}) : {};
  const fieldErr = (k: string) => errors[k] ?? previewFields[k];

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !submit.isPending && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!form.startDate) return setErrors({ startDate: "Choose the first day." });
            if (!form.endDate) return setErrors({ endDate: "Choose the last day." });
            submit.mutate(undefined, { onSuccess: onClose, onError: (err) => err instanceof ApiError && err.fields && setErrors(err.fields) });
          }}
        >
          <DialogHeader>
            <DialogTitle>Request leave</DialogTitle>
            <DialogDescription>Weekends and holidays inside the dates are not counted.</DialogDescription>
          </DialogHeader>
          <Field label="Leave type" required error={fieldErr("leaveTypeId")}>
            <NativeSelect value={form.leaveTypeId} onChange={(e) => set({ leaveTypeId: e.target.value, startHalf: false, endHalf: false })}>
              {balances.map((b) => <option key={b.leaveTypeId} value={b.leaveTypeId}>{b.name}{b.tracksBalance ? ` — ${b.available} available` : ""}</option>)}
            </NativeSelect>
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="First day" required error={fieldErr("startDate")}>
              <Input type="date" className="h-10" value={form.startDate} onChange={(e) => set({ startDate: e.target.value, endDate: form.endDate && form.endDate >= e.target.value ? form.endDate : e.target.value })} />
            </Field>
            <Field label="Last day" required error={fieldErr("endDate")}>
              <Input type="date" className="h-10" min={form.startDate || undefined} value={form.endDate} onChange={(e) => set({ endDate: e.target.value })} />
            </Field>
          </div>
          {type?.allowHalfDay ? (
            <div className="flex flex-col gap-2">
              <label className="flex items-center gap-2.5 text-sm">
                <input type="checkbox" className="size-4 accent-primary" checked={form.startHalf} onChange={(e) => set({ startHalf: e.target.checked })} />
                {single ? "Half day only" : "Start at midday on the first day"}
              </label>
              {!single && form.endDate ? (
                <label className="flex items-center gap-2.5 text-sm">
                  <input type="checkbox" className="size-4 accent-primary" checked={form.endHalf} onChange={(e) => set({ endHalf: e.target.checked })} />
                  Finish at midday on the last day
                </label>
              ) : null}
              {fieldErr("startHalf") ? <p role="alert" className="text-xs text-destructive">{fieldErr("startHalf")}</p> : null}
            </div>
          ) : null}
          <Field label="Reason" hint="Optional. Seen by whoever approves this.">
            <Textarea rows={2} maxLength={500} value={form.reason} onChange={(e) => set({ reason: e.target.value })} />
          </Field>

          {ready && preview.data ? (
            <div role="status" className={cn("flex items-start gap-2.5 rounded-xl px-3.5 py-3 text-sm", preview.data.problem ? "bg-destructive/10 text-destructive" : "bg-muted/60")}>
              {preview.data.problem ? <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> : <CalendarDays className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
              <p>
                {preview.data.problem ?? (
                  <>
                    This uses <strong className="font-semibold">{days(preview.data.days)}</strong>
                    {preview.data.after !== null ? <>, leaving {days(preview.data.after)} of {type?.name.toLowerCase()}.</> : "."}
                  </>
                )}
              </p>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={submit.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={submit.isPending || !!preview.data?.problem}>
              {submit.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Send request
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── Approvals ──

type Approval = LeaveRequest & { balance: number | null; alsoOff: string[] };

function Approvals() {
  const [status, setStatus] = useState<RequestStatus>("PENDING");
  const [rejecting, setRejecting] = useState<Approval | null>(null);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["leave", "approvals", status], queryFn: () => api<{ items: Approval[]; total: number }>("/leave/approvals", { query: { status, pageSize: 50 } }), placeholderData: keepPreviousData });
  const decide = useTimeAction(
    (v: { id: string; decision: "APPROVE" | "REJECT"; note?: string }) => api<LeaveRequest>(`/leave/requests/${v.id}/decide`, { method: "POST", body: { decision: v.decision, note: v.note } }),
    (r) => (r.status === "APPROVED" ? `Approved. ${r.employee.name} has been told.` : `Not approved. ${r.employee.name} has been told why.`),
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="w-full sm:w-56">
        <NativeSelect aria-label="Show" value={status} onChange={(e) => setStatus(e.target.value as RequestStatus)}>
          <option value="PENDING">Waiting for a decision</option>
          <option value="APPROVED">Approved</option>
          <option value="REJECTED">Not approved</option>
          <option value="CANCELLED">Cancelled</option>
        </NativeSelect>
      </div>
      {isPending ? (
        <Skeleton className="h-40 rounded-2xl" />
      ) : error ? (
        <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>
      ) : data.items.length === 0 ? (
        <div className="panel"><EmptyState icon={Inbox} title={status === "PENDING" ? "Nothing is waiting for you" : "Nothing here"} description={status === "PENDING" ? "Leave requests from your team appear here." : undefined} /></div>
      ) : (
        <ul className="flex flex-col gap-3">
          {data.items.map((r) => (
            <li key={r.id} className="panel flex flex-col gap-4 p-5 sm:flex-row sm:items-start">
              <PersonAvatar name={r.employee.name} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{r.employee.name}</p>
                <p className="text-xs text-muted-foreground">{r.employee.jobTitle}{r.employee.department ? ` · ${r.employee.department}` : ""} · asked {timeAgo(r.createdAt)}</p>
                <p className="mt-2.5 text-sm font-medium">{dateRange(r)}</p>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  {r.type.name} · {days(r.days)}
                  {r.balance !== null ? ` · ${days(r.balance)} in their balance` : ""}
                </p>
                {r.reason ? <p className="mt-2 text-sm">“{r.reason}”</p> : null}
                {r.alsoOff.length ? (
                  <p className="mt-2.5 flex items-start gap-1.5 text-xs text-status-risk">
                    <Users className="mt-px size-3.5 shrink-0" aria-hidden />
                    Also off on these dates: {r.alsoOff.join(", ")}
                  </p>
                ) : null}
                {r.decisionNote ? <p className="mt-2 text-xs text-muted-foreground">{r.decidedBy}: “{r.decisionNote}”</p> : null}
              </div>
              {r.can.decide ? (
                <div className="flex shrink-0 gap-2">
                  <Button variant="outline" disabled={decide.isPending} onClick={() => setRejecting(r)}>
                    <X aria-hidden />
                    Decline
                  </Button>
                  <Button disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, decision: "APPROVE" })}>
                    {decide.isPending && decide.variables?.id === r.id ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
                    Approve
                  </Button>
                </div>
              ) : (
                <StatusPill status={r.status} />
              )}
            </li>
          ))}
        </ul>
      )}
      <ReasonDialog
        open={!!rejecting}
        onClose={() => setRejecting(null)}
        title={`Decline ${rejecting?.employee.name}'s leave?`}
        description={rejecting ? `${rejecting.type.name}, ${dateRange(rejecting)}.` : undefined}
        label="Why"
        hint="They see this, so say what would work instead."
        confirmLabel="Decline request"
        destructive
        pending={decide.isPending}
        onConfirm={(note) => decide.mutate({ id: rejecting!.id, decision: "REJECT", note }, { onSuccess: () => setRejecting(null) })}
      />
    </div>
  );
}

// ── Who's off ──

interface CalendarItem {
  id: string;
  startDate: string;
  endDate: string;
  startHalf: boolean;
  endHalf: boolean;
  days: number;
  status: RequestStatus;
  type: string;
  employee: { id: string; name: string; jobTitle: string; department: string | null };
}

function WhoIsOff({ today, canSeeOthers }: { today: string; canSeeOthers: boolean }) {
  const from = isoDay(today);
  const to = new Date(new Date(today).getTime() + 45 * 86_400_000).toISOString().slice(0, 10);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["leave", "calendar", from, to], queryFn: () => api<{ items: CalendarItem[]; holidays: Holiday[] }>("/leave/calendar", { query: { from, to } }) });
  if (isPending) return <Skeleton className="h-48 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const now = data.items.filter((i) => isoDay(i.startDate) <= from && i.status === "APPROVED");
  const later = data.items.filter((i) => isoDay(i.startDate) > from || i.status !== "APPROVED");
  const row = (i: CalendarItem) => (
    <li key={i.id} className="flex items-center gap-3 px-5 py-3">
      <PersonAvatar name={i.employee.name} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{i.employee.name}</p>
        <p className="text-xs text-muted-foreground">{dateRange(i)} · {days(i.days)}</p>
      </div>
      {i.status === "PENDING" ? <StatusPill status="PENDING" /> : <span className="text-xs text-muted-foreground">{i.type}</span>}
    </li>
  );
  return (
    <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-3">
      <div className="flex flex-col gap-5 lg:col-span-2">
        <Panel title="Off today" bodyClassName="px-0 pb-0">
          {now.length ? <ul className="divide-y">{now.map(row)}</ul> : <p className="px-5 pb-5 text-sm text-muted-foreground">{canSeeOthers ? "Nobody in your team is on leave today." : "You are not on leave today."}</p>}
        </Panel>
        <Panel title="Next six weeks" description={canSeeOthers ? "Approved and requested leave for the people you manage, and your own" : "Your own approved and requested leave"} bodyClassName="px-0 pb-0">
          {later.length ? <ul className="divide-y">{later.map(row)}</ul> : <p className="px-5 pb-5 text-sm text-muted-foreground">No leave is planned.</p>}
        </Panel>
      </div>
      <Panel title="Holidays in this period"><HolidayList items={data.holidays} /></Panel>
    </div>
  );
}
