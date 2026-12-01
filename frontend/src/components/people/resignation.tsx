"use client";

import { useQuery } from "@tanstack/react-query";
import { Loader2, LogOut } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ConfirmDialog } from "@/components/shared/dialogs";
import { Panel } from "@/components/shared/panel";
import { Pill } from "@/components/shared/pill";
import { ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useWorkAction } from "@/lib/workplace";

/** Resignations: an employee's own, and the list People Operations and managers see. */

interface Resignation {
  id: string; status: "SUBMITTED" | "ACCEPTED" | "WITHDRAWN"; proposedLastDay: string; agreedLastDay: string | null; submittedAt: string; decidedAt: string | null;
  decidedBy: string | null; note: string | null; transitionCaseId: string | null; reason: string;
  employee: { id: string; name: string; jobTitle: string }; isOwn: boolean; can: { withdraw: boolean; accept: boolean };
}
const KEYS = ["resignations", "transitions", "notifications"];
const fieldsOf = (err: unknown) => (err instanceof ApiError ? (err.fields ?? {}) : {});
const day = (iso: string) => iso.slice(0, 10);
const StatusPill = ({ r }: { r: Resignation }) => (r.status === "SUBMITTED" ? <Pill tone="risk">Waiting for People Operations</Pill> : r.status === "ACCEPTED" ? <Pill tone="ready">Accepted</Pill> : <Pill>Withdrawn</Pill>);

/** For the signed-in employee. Shown under Settings. */
export function MyResignation() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["resignations", "mine"], queryFn: () => api<{ linked: false } | { linked: true; current: Resignation | null; canSubmit: boolean }>("/resignations/mine") });
  const [open, setOpen] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [form, setForm] = useState({ lastWorkingDay: "", reason: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const submit = useWorkAction(KEYS, () => api("/resignations", { method: "POST", body: form }), "Submitted. People Operations and your manager have been told.");
  const withdraw = useWorkAction(KEYS, (id: string) => api(`/resignations/${id}/withdraw`, { method: "POST" }), "Withdrawn. Nothing further will happen.");
  if (isPending) return <Skeleton className="h-40 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  if (!data.linked) return <Panel title="Leaving the company"><p className="text-sm text-muted-foreground">This login is not linked to an employee record.</p></Panel>;
  const r = data.current;
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <Panel title="Leaving the company" description="Tell People Operations and your manager that you intend to leave. Nothing changes until People Operations accept it.">
        {r && r.status !== "WITHDRAWN" ? (
          <div className="flex flex-col gap-3 text-sm">
            <div className="flex flex-wrap items-center gap-3"><StatusPill r={r} /><span className="text-muted-foreground">Submitted {formatDate(r.submittedAt)}</span></div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
              <dt className="text-muted-foreground">Last day you asked for</dt><dd>{formatDate(r.proposedLastDay)}</dd>
              {r.agreedLastDay ? <><dt className="text-muted-foreground">Last day agreed</dt><dd className="font-medium">{formatDate(r.agreedLastDay)}{r.decidedBy ? <span className="font-normal text-muted-foreground"> · by {r.decidedBy}</span> : null}</dd></> : null}
              {r.note ? <><dt className="text-muted-foreground">Note</dt><dd>{r.note}</dd></> : null}
              <dt className="text-muted-foreground">Your reason</dt><dd className="whitespace-pre-wrap">{r.reason}</dd>
            </dl>
            {r.status === "ACCEPTED" ? <p className="text-muted-foreground">Your offboarding is being arranged. Once it is approved, your handover tasks appear in My workspace. If you have changed your mind, talk to People Operations.</p> : null}
            {r.can.withdraw ? <div><Button variant="outline" onClick={() => setWithdrawing(true)}>Withdraw my resignation</Button></div> : null}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {r?.status === "WITHDRAWN" ? <p className="text-sm text-muted-foreground">You withdrew a resignation on {r.decidedAt ? formatDate(r.decidedAt) : "an earlier date"}.</p> : null}
            {data.canSubmit ? <div><Button variant="outline" onClick={() => { setForm({ lastWorkingDay: "", reason: "" }); setErrors({}); setOpen(true); }}><LogOut aria-hidden />Submit my resignation</Button></div> : <p className="text-sm text-muted-foreground">You cannot submit a resignation right now: your departure is already being arranged, or you have not started yet.</p>}
          </div>
        )}
      </Panel>

      <Dialog open={open} onOpenChange={(o) => !o && !submit.isPending && setOpen(false)}>
        <DialogContent className="glass sm:max-w-lg">
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); submit.mutate(undefined, { onSuccess: () => setOpen(false), onError: (err) => setErrors(Object.keys(fieldsOf(err)).length ? fieldsOf(err) : { form: errorMessage(err) }) }); }}>
            <DialogHeader>
              <DialogTitle>Submit your resignation</DialogTitle>
              <DialogDescription>People Operations and your manager will be able to read this. You can withdraw it until People Operations accept it.</DialogDescription>
            </DialogHeader>
            <Field label="The last day you would like to work" required error={errors.lastWorkingDay} hint="People Operations confirm the final date, taking your notice period into account."><Input type="date" className="h-10" value={form.lastWorkingDay} onChange={(e) => { setForm((f) => ({ ...f, lastWorkingDay: e.target.value })); setErrors({}); }} /></Field>
            <Field label="Why you are leaving" required error={errors.reason}><Textarea rows={4} maxLength={2000} value={form.reason} onChange={(e) => { setForm((f) => ({ ...f, reason: e.target.value })); setErrors({}); }} /></Field>
            {errors.form ? <p role="alert" className="text-sm text-destructive">{errors.form}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={submit.isPending} onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={submit.isPending}>{submit.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Submit resignation</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={withdrawing} onClose={() => setWithdrawing(false)} title="Withdraw your resignation?" description="People Operations are told, and nothing further happens. You can submit a new one later." confirmLabel="Withdraw" pending={withdraw.isPending} onConfirm={() => withdraw.mutate(r!.id, { onSuccess: () => setWithdrawing(false) })} />
    </div>
  );
}

/** For People Operations and managers, above the offboarding list. Renders nothing when there is nothing to show. */
export function Resignations() {
  const { data } = useQuery({ queryKey: ["resignations", "list"], queryFn: () => api<{ canAccept: boolean; templates: { id: string; name: string }[]; items: Resignation[] }>("/resignations") });
  const [accepting, setAccepting] = useState<Resignation | null>(null);
  const [form, setForm] = useState({ lastWorkingDay: "", templateId: "", note: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const accept = useWorkAction(KEYS, () => api<{ transitionCaseId: string }>(`/resignations/${accepting!.id}/accept`, { method: "POST", body: { lastWorkingDay: form.lastWorkingDay, templateId: form.templateId || undefined, note: form.note || undefined } }), "Accepted. The offboarding is drafted and waiting to be approved.");
  if (!data?.items.length) return null;
  const waiting = data.items.filter((r) => r.status === "SUBMITTED").length;
  return (
    <Panel title="Resignations" description={waiting ? `${waiting} waiting for People Operations` : "Submitted in the last three months"} className="mb-5" bodyClassName="px-0 pb-0">
      <ul className="divide-y">
        {data.items.map((r) => (
          <li key={r.id} className="flex flex-col gap-2 px-5 py-4">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <p className="min-w-0 flex-1 text-sm font-medium">{r.employee.name} <span className="font-normal text-muted-foreground">· {r.employee.jobTitle}</span></p>
              <StatusPill r={r} />
              {r.can.accept ? <Button size="sm" onClick={() => { setAccepting(r); setForm({ lastWorkingDay: day(r.proposedLastDay), templateId: data.templates[0]?.id ?? "", note: "" }); setErrors({}); }}>Accept and draft offboarding</Button> : null}
              {r.transitionCaseId ? <Button size="sm" variant="outline" nativeButton={false} render={<Link href={`/offboarding/${r.transitionCaseId}`} />}>Open offboarding</Button> : null}
            </div>
            <p className="text-xs text-muted-foreground">Submitted {formatDate(r.submittedAt)} · asked for {formatDate(r.proposedLastDay)}{r.agreedLastDay ? ` · agreed ${formatDate(r.agreedLastDay)}` : ""}{r.decidedBy ? ` by ${r.decidedBy}` : ""}</p>
            <p className="max-w-3xl text-sm whitespace-pre-wrap">{r.reason}</p>
          </li>
        ))}
      </ul>
      {data.canAccept ? null : <p className="border-t px-5 py-3 text-xs text-muted-foreground">People Operations accept a resignation and agree the last day. You see the ones from your team.</p>}

      <Dialog open={!!accepting} onOpenChange={(o) => !o && !accept.isPending && setAccepting(null)}>
        <DialogContent className="glass sm:max-w-lg">
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); accept.mutate(undefined, { onSuccess: () => setAccepting(null), onError: (err) => setErrors(Object.keys(fieldsOf(err)).length ? fieldsOf(err) : { form: errorMessage(err) }) }); }}>
            <DialogHeader>
              <DialogTitle>Accept {accepting?.employee.name}&apos;s resignation</DialogTitle>
              <DialogDescription>This drafts their offboarding with the last day below. It still has to be approved before anything changes for them.</DialogDescription>
            </DialogHeader>
            <Field label="Last working day" required error={errors.lastWorkingDay} hint={accepting ? `They asked for ${formatDate(accepting.proposedLastDay)}.` : undefined}><Input type="date" className="h-10" value={form.lastWorkingDay} onChange={(e) => { setForm((f) => ({ ...f, lastWorkingDay: e.target.value })); setErrors({}); }} /></Field>
            <Field label="Offboarding template" error={errors.templateId}><NativeSelect value={form.templateId} onChange={(e) => setForm((f) => ({ ...f, templateId: e.target.value }))}>{data.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</NativeSelect></Field>
            <Field label="Note to the employee" error={errors.note} hint="Optional. For example, why the date differs from what they asked for."><Input className="h-10" maxLength={500} value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} /></Field>
            {errors.form ? <p role="alert" className="text-sm text-destructive">{errors.form}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={accept.isPending} onClick={() => setAccepting(null)}>Cancel</Button>
              <Button type="submit" disabled={accept.isPending}>{accept.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Accept</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}
