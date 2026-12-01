"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, Inbox, LifeBuoy, Loader2, Lock, Plus, Send } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { Pill } from "@/components/shared/pill";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { TAB_CLASS } from "@/components/leave/leave";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useLinkedTab } from "@/lib/time";
import { TICKET_STATUS, useWorkAction, type Ticket, type TicketStatus, type TicketSummary } from "@/lib/workplace";
import { cn } from "@/lib/utils";

const KEYS = ["helpdesk"];
const PRIORITY: Record<string, string> = { LOW: "Low", MEDIUM: "Normal", HIGH: "Urgent", CRITICAL: "Critical" };

function TicketRows({ items, agent }: { items: TicketSummary[]; agent: boolean }) {
  return (
    <ul className="panel divide-y">
      {items.map((t) => {
        const status = TICKET_STATUS[t.status];
        return (
          <li key={t.id}>
            <Link href={`/helpdesk/${t.id}`} className="flex flex-col gap-2 px-5 py-3.5 transition-colors duration-150 hover:bg-accent/60 sm:flex-row sm:items-center sm:gap-4">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium"><span className="text-muted-foreground tabular-nums">#{t.number}</span> {t.subject}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {t.categoryLabel}{agent ? ` · ${t.requester.name}${t.requester.department ? `, ${t.requester.department}` : ""}` : ""} · updated {timeAgo(t.updatedAt)}
                  {agent ? ` · ${t.assignee ? t.assignee.name : "unassigned"}` : ""}
                </span>
              </span>
              {t.priority === "HIGH" || t.priority === "CRITICAL" ? <Pill tone="blocked">{PRIORITY[t.priority]}</Pill> : null}
              {agent && t.awaitingFirstResponse ? <Pill tone="risk">No reply yet</Pill> : null}
              <Pill tone={status.tone}>{agent ? status.label : status.forRequester}</Pill>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function Helpdesk() {
  const linked = useLinkedTab();
  const [chosen, setChosen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["helpdesk", "mine"], queryFn: () => api<{ isAgent: boolean; categories: { key: string; label: string }[]; items: TicketSummary[] }>("/helpdesk/mine") });
  if (isPending) return <><PageHeader title="Helpdesk" /><Skeleton className="h-64 rounded-2xl" /></>;
  if (error) return <><PageHeader title="Helpdesk" /><div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;
  const tab = chosen ?? (data.isAgent && linked === "queue" ? "queue" : "mine");
  const mine = data.items.length ? <TicketRows items={data.items} agent={false} /> : <div className="panel"><EmptyState icon={LifeBuoy} title="You have not raised anything" description="Ask People Operations, payroll or IT a question. Only the team that handles it can read it." action={<Button variant="outline" onClick={() => setCreating(true)}>Ask a question</Button>} /></div>;
  return (
    <>
      <PageHeader title="Helpdesk" description="Questions for People Operations, payroll and IT. Each ticket is visible only to you and the team that handles it." actions={<Button onClick={() => setCreating(true)}><Plus aria-hidden />New ticket</Button>} />
      {data.isAgent ? (
        <Tabs value={tab} onValueChange={(v) => setChosen(String(v))} className="gap-5">
          <div className="overflow-x-auto"><TabsList variant="line" className="h-10 gap-1 border-b"><TabsTrigger value="mine" className={TAB_CLASS}>My tickets</TabsTrigger><TabsTrigger value="queue" className={TAB_CLASS}>Team queue</TabsTrigger></TabsList></div>
          <TabsContent value="mine">{mine}</TabsContent>
          <TabsContent value="queue"><Queue /></TabsContent>
        </Tabs>
      ) : mine}
      <NewTicket open={creating} onClose={() => setCreating(false)} categories={data.categories} />
    </>
  );
}

function Queue() {
  const [view, setView] = useState("open");
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["helpdesk", "queue", view], queryFn: () => api<{ counts: { open: number; unassigned: number; waiting: number; mine: number }; items: TicketSummary[]; total: number }>("/helpdesk/queue", { query: { view, pageSize: 50 } }), placeholderData: keepPreviousData, refetchInterval: 60_000 });
  if (isPending) return <Skeleton className="h-48 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  return (
    <div className="flex flex-col gap-4">
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[["Open", data.counts.open, false], ["Unassigned", data.counts.unassigned, data.counts.unassigned > 0], ["Assigned to me", data.counts.mine, false], ["Waiting for a reply", data.counts.waiting, false]].map(([label, value, warn]) => (
          <li key={String(label)} className="panel px-4 py-3"><p className="text-xs text-muted-foreground">{label}</p><p className={cn("mt-0.5 text-2xl font-semibold tabular-nums", warn && "text-status-risk")}>{value}</p></li>
        ))}
      </ul>
      <div className="w-full sm:w-56">
        <NativeSelect aria-label="Show" value={view} onChange={(e) => setView(e.target.value)}>
          <option value="open">All open</option>
          <option value="unassigned">Unassigned</option>
          <option value="mine">Assigned to me</option>
          <option value="resolved">Resolved and closed</option>
        </NativeSelect>
      </div>
      {data.items.length ? <TicketRows items={data.items} agent /> : <div className="panel"><EmptyState icon={Inbox} title="Nothing here" description={view === "open" ? "No open tickets for your team." : undefined} /></div>}
    </div>
  );
}

function NewTicket({ open, onClose, categories }: { open: boolean; onClose: () => void; categories: { key: string; label: string }[] }) {
  const router = useRouter();
  const blank = { category: "", subject: "", body: "", priority: "MEDIUM" };
  const [form, setForm] = useState(blank);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) { setWasOpen(open); if (open) { setForm(blank); setErrors({}); } }
  const create = useWorkAction(KEYS, () => api<Ticket>("/helpdesk/tickets", { method: "POST", body: form }), (t) => `Ticket #${t.number} sent. The team has been notified.`);
  const set = (patch: Partial<typeof form>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !create.isPending && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (!form.category) return setErrors({ category: "Choose what this is about." }); create.mutate(undefined, { onSuccess: (t) => { onClose(); router.push(`/helpdesk/${t.id}`); }, onError: (err) => setErrors(err instanceof ApiError ? (err.fields ?? {}) : {}) }); }}>
          <DialogHeader>
            <DialogTitle>New ticket</DialogTitle>
            <DialogDescription>What it is about decides which team receives it. Nobody else can read it.</DialogDescription>
          </DialogHeader>
          <Field label="What is this about" required error={errors.category}>
            <NativeSelect value={form.category} onChange={(e) => set({ category: e.target.value })}><option value="">Choose…</option>{categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</NativeSelect>
          </Field>
          <Field label="Subject" required error={errors.subject}><Input className="h-10" maxLength={120} value={form.subject} onChange={(e) => set({ subject: e.target.value })} /></Field>
          <Field label="What do you need" required error={errors.body} hint="Do not include passwords or full account numbers."><Textarea rows={5} maxLength={4000} value={form.body} onChange={(e) => set({ body: e.target.value })} /></Field>
          <Field label="How urgent">
            <NativeSelect value={form.priority} onChange={(e) => set({ priority: e.target.value })}><option value="LOW">Whenever possible</option><option value="MEDIUM">Normal</option><option value="HIGH">Urgent: it is stopping me working or being paid</option></NativeSelect>
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={create.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={create.isPending}>{create.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}Send</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── One ticket ──

export function TicketPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data: t, error, isPending, refetch } = useQuery({ queryKey: ["helpdesk", "ticket", id], queryFn: () => api<Ticket>(`/helpdesk/tickets/${id}`), refetchInterval: 30_000 });
  const [body, setBody] = useState("");
  const [internal, setInternal] = useState(false);
  const [problem, setProblem] = useState<string>();
  const reply = useWorkAction(KEYS, (setStatus?: "WAITING" | "RESOLVED") => api<Ticket>(`/helpdesk/tickets/${id}/reply`, { method: "POST", body: { body, internal, setStatus } }), (r) => (r.status === "RESOLVED" ? "Resolved. They have been told." : "Sent."));
  const update = useWorkAction(KEYS, (patch: { status?: TicketStatus; assigneeId?: string | null; category?: string; priority?: string }) => api<Ticket | { moved: true }>(`/helpdesk/tickets/${id}`, { method: "PATCH", body: patch }), "Updated.");
  const back = <Link href="/helpdesk" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" aria-hidden />Helpdesk</Link>;
  if (isPending) return <>{back}<Skeleton className="h-80 rounded-2xl" /></>;
  if (error) return <>{back}<div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;
  const status = TICKET_STATUS[t.status];
  const send = (setStatus?: "WAITING" | "RESOLVED") => {
    if (!body.trim()) return setProblem("Write a reply.");
    reply.mutate(setStatus, { onSuccess: () => { setBody(""); setInternal(false); setProblem(undefined); }, onError: (err) => setProblem(errorMessage(err)) });
  };
  const change = (patch: Parameters<typeof update.mutate>[0]) => update.mutate(patch, { onSuccess: (r) => "moved" in r && router.push("/helpdesk?tab=queue") });
  return (
    <>
      {back}
      <PageHeader title={`#${t.number} ${t.subject}`} description={<>{t.categoryLabel} · raised by {t.isMine ? "you" : t.requester.name}{!t.isMine && t.requester.jobTitle ? `, ${t.requester.jobTitle}` : ""} {timeAgo(t.createdAt)}</>} actions={<Pill tone={status.tone}>{t.can.handle ? status.label : status.forRequester}</Pill>} />
      <div className={cn("grid grid-cols-1 gap-5 *:min-w-0", t.can.handle && "lg:grid-cols-[1fr_18rem]")}>
        <div className="flex flex-col gap-4">
          <ol className="flex flex-col gap-3">
            {t.messages.map((m) => (
              <li key={m.id} className={cn("panel p-4", m.internal && "border-status-risk/40 bg-status-risk/6")}>
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <span className="text-sm font-medium text-foreground">{m.author}</span>
                  {m.fromRequester ? null : <span>· {t.categoryLabel} team</span>}
                  <span>· {timeAgo(m.createdAt)}</span>
                  {m.internal ? <span className="inline-flex items-center gap-1 font-medium text-status-risk"><Lock className="size-3" aria-hidden />Internal note, not shown to {t.requester.name}</span> : null}
                </p>
                <p className="mt-2 text-sm whitespace-pre-wrap">{m.body}</p>
              </li>
            ))}
          </ol>
          {t.can.close ? (
            <div className="panel flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
              <p className="flex-1 text-sm">This was marked as resolved. Is it fixed?</p>
              <Button variant="outline" disabled={update.isPending} onClick={() => change({ status: "OPEN" })}>No, reopen it</Button>
              <Button disabled={update.isPending} onClick={() => change({ status: "CLOSED" })}><Check aria-hidden />Yes, close it</Button>
            </div>
          ) : null}
          {t.can.reply ? (
            <form className="panel grid gap-3 p-4" onSubmit={(e) => { e.preventDefault(); send(); }}>
              <Field label={internal ? "Internal note" : "Reply"} error={problem}><Textarea rows={4} maxLength={4000} value={body} onChange={(e) => { setBody(e.target.value); setProblem(undefined); }} /></Field>
              {t.can.handle ? <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={internal} onChange={(e) => setInternal(e.target.checked)} />Internal note: only the team sees it</label> : null}
              <div className="flex flex-wrap justify-end gap-2">
                {t.can.handle && !internal ? (
                  <>
                    <Button type="button" variant="outline" disabled={reply.isPending} onClick={() => send("WAITING")}>Send and wait for their reply</Button>
                    <Button type="button" variant="outline" disabled={reply.isPending} onClick={() => send("RESOLVED")}><Check aria-hidden />Send and resolve</Button>
                  </>
                ) : null}
                <Button type="submit" disabled={reply.isPending}>{reply.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}{internal ? "Add note" : "Send"}</Button>
              </div>
            </form>
          ) : <p className="text-sm text-muted-foreground">This ticket is closed. Raise a new one if you need more help.</p>}
        </div>
        {t.can.handle ? (
          <Panel title="Handling" className="h-fit">
            <div className="grid gap-4">
              <Field label="Assigned to">
                <NativeSelect value={t.assignee?.id ?? ""} disabled={update.isPending} onChange={(e) => change({ assigneeId: e.target.value || null })}><option value="">Nobody yet</option>{t.team.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</NativeSelect>
              </Field>
              <Field label="Status">
                <NativeSelect value={t.status} disabled={update.isPending} onChange={(e) => change({ status: e.target.value as TicketStatus })}>{(["OPEN", "IN_PROGRESS", "WAITING", "RESOLVED"] as const).map((s) => <option key={s} value={s}>{TICKET_STATUS[s].label}</option>)}</NativeSelect>
              </Field>
              <Field label="Urgency">
                <NativeSelect value={t.priority} disabled={update.isPending} onChange={(e) => change({ priority: e.target.value })}><option value="LOW">Low</option><option value="MEDIUM">Normal</option><option value="HIGH">Urgent</option></NativeSelect>
              </Field>
              <Field label="Category" hint="Changing it can move the ticket to another team, and out of your view.">
                <NativeSelect value={t.category} disabled={update.isPending} onChange={(e) => change({ category: e.target.value })}>{t.categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</NativeSelect>
              </Field>
            </div>
          </Panel>
        ) : null}
      </div>
    </>
  );
}
