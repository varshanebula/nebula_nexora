"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, Clock, Loader2, Lock, Send } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ConfirmDialog } from "@/components/shared/dialogs";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { Pill } from "@/components/shared/pill";
import { ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { RATINGS, REVIEW_STATUS, useWorkAction, type ManagerReview, type Review, type SelfReview } from "@/lib/workplace";
import { cn } from "@/lib/utils";
import { ProgressBar } from "./performance";

const KEYS = ["reviews", "review-cycles"];
const fieldsOf = (err: unknown) => (err instanceof ApiError ? (err.fields ?? {}) : {});

function Rating({ value, onChange, error, legend }: { value: number | null; onChange: (n: number) => void; error?: string; legend: string }) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
        {RATINGS.map((label, i) => (
          <label key={label} className={cn("flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors duration-150 sm:flex-col sm:items-start sm:gap-0.5", value === i + 1 ? "border-primary bg-primary/10" : "hover:bg-accent/60")}>
            <input type="radio" name={legend} className="sr-only" checked={value === i + 1} onChange={() => onChange(i + 1)} />
            <span className="font-semibold tabular-nums">{i + 1}</span>
            <span className="text-xs text-muted-foreground">{label}</span>
          </label>
        ))}
      </div>
      {error ? <p role="alert" className="mt-1.5 text-xs text-destructive">{error}</p> : null}
    </fieldset>
  );
}

const Answer = ({ label, text }: { label: string; text: string }) => (text ? <div><h3 className="text-xs font-semibold text-muted-foreground">{label}</h3><p className="mt-1 text-sm whitespace-pre-wrap">{text}</p></div> : null);
const RatingLine = ({ rating }: { rating: number | null }) => (rating ? <p className="text-sm"><span className="font-semibold">{rating} of 5</span> <span className="text-muted-foreground">· {RATINGS[rating - 1]}</span></p> : null);
const Waiting = ({ children }: { children: React.ReactNode }) => <p className="flex items-start gap-2 text-sm text-muted-foreground"><Clock className="mt-0.5 size-4 shrink-0" aria-hidden />{children}</p>;

function SelfForm({ r }: { r: Review }) {
  const [form, setForm] = useState<SelfReview>(r.self ?? { achievements: "", challenges: "", nextGoals: "", rating: null });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState(false);
  const save = useWorkAction(KEYS, (submit: boolean) => api<Review>(submit ? `/reviews/${r.id}/self/submit` : `/reviews/${r.id}/self`, { method: submit ? "POST" : "PUT", body: form }), (x) => (x.status === "MANAGER_PENDING" ? "Submitted. Your reviewer has been told." : "Draft saved. Only you can see it."));
  const set = (patch: Partial<SelfReview>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  return (
    <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); setConfirm(true); }}>
      <Field label="What did you achieve?" required error={errors.achievements} hint="Your goals above are a good place to start."><Textarea rows={5} maxLength={3000} value={form.achievements} onChange={(e) => set({ achievements: e.target.value })} /></Field>
      <Field label="What was difficult, or did not go as planned?" error={errors.challenges}><Textarea rows={3} maxLength={3000} value={form.challenges} onChange={(e) => set({ challenges: e.target.value })} /></Field>
      <Field label="What do you want to do next?" error={errors.nextGoals}><Textarea rows={3} maxLength={3000} value={form.nextGoals} onChange={(e) => set({ nextGoals: e.target.value })} /></Field>
      <Rating legend="How would you rate this period?" value={form.rating} onChange={(n) => set({ rating: n })} error={errors.rating} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={save.isPending} onClick={() => save.mutate(false)}>Save draft</Button>
        <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}Submit to {r.reviewer?.name ?? "your reviewer"}</Button>
      </div>
      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} title="Submit your self-assessment?" description={`${r.reviewer?.name ?? "Your reviewer"} will be able to read it, and you will not be able to change it afterwards.`} confirmLabel="Submit" pending={save.isPending} onConfirm={() => save.mutate(true, { onSettled: () => setConfirm(false), onError: (err) => setErrors(fieldsOf(err)) })} />
    </form>
  );
}

function ManagerForm({ r }: { r: Review }) {
  const [form, setForm] = useState<ManagerReview>(r.manager ?? { strengths: "", improvements: "", summary: "", rating: null });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState(false);
  const save = useWorkAction(KEYS, (share: boolean) => api<Review>(share ? `/reviews/${r.id}/share` : `/reviews/${r.id}/manager`, { method: share ? "POST" : "PUT", body: form }), (x) => (x.status === "SHARED" ? `Shared. ${r.employee.name} has been told.` : "Draft saved. Only you can see it."));
  const set = (patch: Partial<ManagerReview>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  const first = r.employee.name.split(" ")[0];
  return (
    <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); setConfirm(true); }}>
      <Field label={`What did ${first} do well?`} error={errors.strengths}><Textarea rows={4} maxLength={3000} value={form.strengths} onChange={(e) => set({ strengths: e.target.value })} /></Field>
      <Field label={`What should ${first} work on?`} error={errors.improvements}><Textarea rows={3} maxLength={3000} value={form.improvements} onChange={(e) => set({ improvements: e.target.value })} /></Field>
      <Field label="Summary" required error={errors.summary}><Textarea rows={3} maxLength={3000} value={form.summary} onChange={(e) => set({ summary: e.target.value })} /></Field>
      <Rating legend="Overall rating" value={form.rating} onChange={(n) => set({ rating: n })} error={errors.rating} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={save.isPending} onClick={() => save.mutate(false)}>Save draft</Button>
        <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}Share with {first}</Button>
      </div>
      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} title={`Share this review with ${first}?`} description="They will be able to read all of it, including the rating, and you will not be able to change it afterwards. Have the conversation first." confirmLabel="Share review" pending={save.isPending} onConfirm={() => save.mutate(true, { onSettled: () => setConfirm(false), onError: (err) => setErrors(fieldsOf(err)) })} />
    </form>
  );
}

export function ReviewPage() {
  const { id } = useParams<{ id: string }>();
  const { data: r, error, isPending, refetch } = useQuery({ queryKey: ["reviews", "one", id], queryFn: () => api<Review>(`/reviews/${id}`) });
  const [comment, setComment] = useState("");
  const [q, setQ] = useState("");
  const acknowledge = useWorkAction(KEYS, () => api<Review>(`/reviews/${id}/acknowledge`, { method: "POST", body: { comment } }), "Acknowledged.");
  const skip = useWorkAction(KEYS, () => api<Review>(`/reviews/${id}/skip-self`, { method: "POST" }), "Moved on. The reviewer can now write the review.");
  const reassign = useWorkAction(KEYS, (reviewerId: string) => api<Review>(`/reviews/${id}/reviewer`, { method: "PUT", body: { reviewerId } }), (x) => `${x.reviewer?.name} is now the reviewer.`);
  const search = useQuery({ queryKey: ["employees", "pick", q], queryFn: () => api<{ items: { id: string; fullName: string; jobTitle: string }[] }>("/employees", { query: { q, pageSize: 5 } }), enabled: !!r?.can.reassign && q.trim().length >= 2 });
  const back = <Link href="/performance?tab=reviews" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" aria-hidden />Performance</Link>;
  if (isPending) return <>{back}<Skeleton className="h-96 rounded-2xl" /></>;
  if (error) return <>{back}<div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;
  const mine = r.role === "subject";
  const first = r.employee.name.split(" ")[0];
  const closed = r.cycle.status === "CLOSED";
  return (
    <>
      {back}
      <PageHeader
        title={mine ? `Your review: ${r.cycle.name}` : `${r.employee.name}: ${r.cycle.name}`}
        description={<>{formatDate(r.cycle.periodStart)} to {formatDate(r.cycle.periodEnd)} · reviewed by {r.reviewer?.name ?? "nobody yet"}{closed ? " · this cycle is closed" : ""}</>}
        actions={<Pill tone={REVIEW_STATUS[r.status].tone}>{REVIEW_STATUS[r.status].label}</Pill>}
      />
      <div className="mx-auto flex max-w-4xl flex-col gap-5">
        {r.role === "hr" ? (
          <Panel title="People Operations" description="You can see what has been submitted and shared, not drafts.">
            <div className="flex flex-col gap-4">
              {r.can.skipSelf ? <div className="flex flex-col gap-2 sm:flex-row sm:items-center"><p className="flex-1 text-sm text-muted-foreground">If {first} cannot write a self-assessment, move the review on so the reviewer is not blocked.</p><Button variant="outline" disabled={skip.isPending} onClick={() => skip.mutate()}>Skip the self-assessment</Button></div> : null}
              {r.can.reassign ? (
                <div>
                  <Field label="Change the reviewer" hint="A new reviewer starts from a blank page."><Input className="h-10 sm:max-w-xs" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
                  {search.data?.items.length ? <ul className="mt-2 divide-y rounded-xl border sm:max-w-xs">{search.data.items.filter((e) => e.id !== r.employee.id).map((e) => <li key={e.id}><button type="button" disabled={reassign.isPending} className="flex w-full flex-col px-3 py-2 text-left text-sm hover:bg-accent/70" onClick={() => reassign.mutate(e.id, { onSuccess: () => setQ("") })}><span className="font-medium">{e.fullName}</span><span className="text-xs text-muted-foreground">{e.jobTitle}</span></button></li>)}</ul> : null}
                </div>
              ) : null}
            </div>
          </Panel>
        ) : null}

        <Panel title="Goals in this period">
          {r.goals.length ? (
            <ul className="flex flex-col gap-3">{r.goals.map((g) => <li key={g.id}><div className="mb-1 flex items-baseline justify-between gap-3 text-sm"><span>{g.title}</span><span className="shrink-0 text-xs text-muted-foreground tabular-nums">{g.status === "DONE" ? "Done" : `${g.progress}%`}</span></div><ProgressBar value={g.progress} label={`Progress on ${g.title}`} /></li>)}</ul>
          ) : <p className="text-sm text-muted-foreground">No goals were recorded for this period.</p>}
        </Panel>

        <Panel title={mine ? "Your self-assessment" : `${first}'s self-assessment`} description={r.selfSubmittedAt ? `Submitted ${formatDate(r.selfSubmittedAt)}` : mine && !closed ? `Due ${formatDate(r.cycle.selfDueDate)}. Only you can see it until you submit.` : undefined}>
          {r.can.editSelf ? <SelfForm r={r} /> : r.self ? (
            <div className="flex flex-col gap-4"><Answer label="Achievements" text={r.self.achievements} /><Answer label="Difficulties" text={r.self.challenges} /><Answer label="What next" text={r.self.nextGoals} /><RatingLine rating={r.self.rating} /></div>
          ) : <Waiting>{r.status === "SELF_PENDING" ? `${mine ? "You have" : `${first} has`} not submitted a self-assessment yet.` : "No self-assessment was written for this review."}</Waiting>}
        </Panel>

        <Panel title={r.role === "reviewer" ? "Your review" : "Manager's review"} description={r.sharedAt ? `Shared ${formatDate(r.sharedAt)}` : r.role === "reviewer" && !closed ? `Due ${formatDate(r.cycle.managerDueDate)}. ${first} cannot see it until you share it.` : undefined}>
          {r.can.editManager ? <ManagerForm r={r} /> : r.manager ? (
            <div className="flex flex-col gap-4"><Answer label="Strengths" text={r.manager.strengths} /><Answer label="To work on" text={r.manager.improvements} /><Answer label="Summary" text={r.manager.summary} /><RatingLine rating={r.manager.rating} /></div>
          ) : r.role === "reviewer" && r.status === "SELF_PENDING" ? <Waiting>You can write your review once {first} has submitted their self-assessment.</Waiting>
            : <p className="flex items-start gap-2 text-sm text-muted-foreground"><Lock className="mt-0.5 size-4 shrink-0" aria-hidden />{mine ? "Your manager's review appears here once they share it with you." : "The review has not been shared yet. Drafts are visible only to the reviewer."}</p>}
        </Panel>

        {r.status === "SHARED" || r.status === "ACKNOWLEDGED" ? (
          <Panel title={mine ? "Your response" : `${first}'s response`}>
            {r.can.acknowledge ? (
              <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); acknowledge.mutate(); }}>
                <Field label="Anything you want to add" hint="Optional. Acknowledging means you have read the review, not that you agree with all of it."><Textarea rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} /></Field>
                <div><Button type="submit" disabled={acknowledge.isPending}>{acknowledge.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}Acknowledge</Button></div>
              </form>
            ) : r.status === "ACKNOWLEDGED" ? (
              <div><p className="text-sm text-muted-foreground">Acknowledged {r.acknowledgedAt ? formatDate(r.acknowledgedAt) : ""}.</p>{r.response ? <p className="mt-2 text-sm whitespace-pre-wrap">“{r.response}”</p> : null}</div>
            ) : <Waiting>{first} has not acknowledged the review yet.</Waiting>}
          </Panel>
        ) : null}
      </div>
    </>
  );
}
