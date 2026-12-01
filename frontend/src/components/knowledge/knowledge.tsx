"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, BookOpen, Check, ChevronLeft, ChevronRight, CircleCheck, FileQuestion, Loader2, MessageCircleQuestion, Pencil, Plus, Search, SearchX, ShieldCheck, Sparkles, Trash2, Undo2 } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ConfirmDialog, ReasonDialog } from "@/components/shared/dialogs";
import { Field } from "@/components/shared/field";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, errorMessage } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { KNOWLEDGE_STATUS, KNOWLEDGE_TYPE, SECTIONS, useCaptureOptions, useKnowledge, type KnowledgeDetail, type KnowledgeItem } from "@/lib/knowledge";
import { TRANSITION } from "@/lib/labels";
import { caseHref, useCaseAction } from "@/lib/transitions";
import { cn } from "@/lib/utils";
import { CaptureForm } from "./capture-form";

const chip = "inline-flex h-6 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap";
const PAGE_SIZE = 12;

/** The four judgements a handover passes through. Verified only when all are done. */
function Steps({ item, compact }: { item: KnowledgeItem; compact?: boolean }) {
  const next = item.steps.findIndex((s) => !s.done);
  return (
    <ol className={cn("flex flex-wrap items-center gap-x-1.5 gap-y-1", compact && "gap-x-1")} aria-label="Validation progress">
      {item.steps.map((s, i) => (
        <li key={s.key} className="flex items-center gap-1.5" aria-current={i === next ? "step" : undefined}>
          {i > 0 ? <span className={cn("h-px", compact ? "w-2" : "w-3 sm:w-5", item.steps[i - 1]!.done ? "bg-status-ready" : "bg-border")} aria-hidden /> : null}
          <span className={cn("flex items-center gap-1 text-xs font-medium whitespace-nowrap", s.done ? "text-status-ready" : i === next ? "text-foreground" : "text-muted-foreground")} title={s.by ? `${s.label} — ${s.by}` : s.label}>
            {s.done ? <CircleCheck className="size-3.5" aria-hidden /> : <span className={cn("size-3.5 rounded-full border-2", i === next ? "border-primary" : "border-border")} aria-hidden />}
            <span className={cn(compact && "sr-only")}>{s.label}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

// ── Directory ──

interface Page {
  items: KnowledgeItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: { mine: number; toValidate: number };
  canCapture: boolean;
}
const VIEWS = [
  ["all", "All"],
  ["mine", "Mine"],
  ["to_validate", "For me to validate"],
  ["to_confirm", "For me to confirm"],
  ["not_verified", "Not yet verified"],
] as const;

export function KnowledgeDirectory() {
  const [view, setView] = useState<(typeof VIEWS)[number][0]>("all");
  const [type, setType] = useState("");
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => { setQ(text.trim()); setPage(1); }, 250);
    return () => clearTimeout(t);
  }, [text]);
  const { data, error, isPending, isPlaceholderData, refetch } = useQuery({
    queryKey: ["knowledge", "list", view, type, q, page],
    queryFn: ({ signal }) => api<Page>("/knowledge", { query: { view, type, q, page, pageSize: PAGE_SIZE }, signal }),
    placeholderData: (prev) => prev,
  });
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const capture = data?.canCapture ? (
    <Button size="lg" nativeButton={false} render={<Link href="/knowledge/new" />}>
      <Plus aria-hidden />
      Capture knowledge
    </Button>
  ) : null;
  const badge = (v: string) => (v === "mine" ? data?.counts.mine : v === "to_validate" ? data?.counts.toValidate : 0);

  return (
    <>
      <PageHeader title="Knowledge" description="What people know, written down and checked by whoever takes it over. Verified only after owner, successor and manager have each signed off." actions={capture} />
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <div role="group" aria-label="View" className="flex w-max gap-1">
            {VIEWS.map(([v, label]) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => { setView(v); setPage(1); }} className={cn("flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium whitespace-nowrap transition-colors duration-150 pointer-coarse:h-11", view === v ? "bg-accent text-foreground ring-1 ring-border" : "text-muted-foreground hover:text-foreground")}>
                {label}
                {badge(v) ? <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">{badge(v)}</span> : null}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_13rem] lg:w-[30rem]">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input type="search" aria-label="Search knowledge by title or owner" placeholder="Search title or owner" value={text} onChange={(e) => setText(e.target.value)} className="h-10 w-full rounded-lg border border-input bg-transparent pr-3 pl-9 text-sm transition-colors duration-150 outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11 dark:bg-input/30" />
          </div>
          <NativeSelect aria-label="Filter by kind" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
            <option value="">All kinds</option>
            {Object.entries(KNOWLEDGE_TYPE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </NativeSelect>
        </div>
      </div>

      <div className={cn("panel overflow-hidden transition-opacity duration-150", isPlaceholderData && "opacity-60")} aria-busy={isPending || isPlaceholderData}>
        {isPending ? (
          <div className="space-y-3 p-4">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
        ) : error ? (
          <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
        ) : data.items.length === 0 ? (
          q || type || view !== "all" ? (
            <EmptyState icon={SearchX} title="Nothing here" description={view === "to_validate" ? "Nobody is waiting for you to validate anything." : view === "to_confirm" ? "Nothing is waiting for your confirmation." : "Try a different search or view."} />
          ) : (
            <EmptyState icon={BookOpen} title="No knowledge captured yet" description="Capture how something works so it survives when its owner moves or leaves." action={capture ?? undefined} />
          )
        ) : (
          <ul>
            {data.items.map((k) => (
              <li key={k.id} className="relative flex flex-col gap-3 border-b px-4 py-3.5 transition-colors duration-150 last:border-0 hover:bg-accent/40 sm:px-5 lg:flex-row lg:items-center">
                <div className="min-w-0 flex-1">
                  <Link href={`/knowledge/${k.id}`} className="block truncate text-sm font-medium after:absolute after:inset-0 hover:underline">{k.title}</Link>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                    <span>{KNOWLEDGE_TYPE[k.type] ?? k.type}</span>·<span>{k.owner.fullName}</span>
                    <ArrowRight className="size-3" aria-label="to" />
                    <span className={cn(!k.successor && "text-status-risk")}>{k.successor?.fullName ?? "no successor"}</span>·<span>updated {timeAgo(k.updatedAt)}</span>
                  </p>
                  {k.waitingOn ? <p className="mt-0.5 truncate text-xs text-muted-foreground">Waiting on {k.waitingOn}</p> : null}
                </div>
                <div className="flex items-center gap-3 lg:shrink-0">
                  <Steps item={k} compact />
                  <span className={cn(chip, "min-w-[8.5rem] justify-center", KNOWLEDGE_STATUS[k.status].className)}>{KNOWLEDGE_STATUS[k.status].label}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {data && pages > 1 ? (
        <nav aria-label="Pagination" className="mt-4 flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground tabular-nums">{(data.page - 1) * PAGE_SIZE + 1}–{Math.min(data.page * PAGE_SIZE, data.total)} of {data.total}</p>
          <div className="flex gap-2">
            <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft aria-hidden />Previous</Button>
            <Button variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next<ChevronRight aria-hidden /></Button>
          </div>
        </nav>
      ) : null}
    </>
  );
}

// ── Capture pages ──

export function NewKnowledge() {
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Capture knowledge" description="Answer in your own words. Your answers are arranged into a document for you to review — nothing is added that you did not write." />
      <CaptureForm />
    </div>
  );
}

export function EditKnowledge() {
  const { id } = useParams<{ id: string }>();
  const { data, error, isPending, refetch } = useKnowledge(id);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={data ? `Revise “${data.title}”` : "Revise answers"} description="Changing the answers sends this back to the start: it is structured and reviewed again." />
      {isPending ? <Skeleton className="h-[40rem] w-full rounded-2xl" /> : error ? <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div> : !data.can.editAnswers ? (
        <div className="panel"><EmptyState icon={ShieldCheck} title="This can no longer be edited" description="Once the owner has approved it, the answers are fixed. A successor can send it back if something is missing." action={<Button variant="outline" nativeButton={false} render={<Link href={`/knowledge/${id}`} />}>Back</Button>} /></div>
      ) : (
        <CaptureForm key={data.updatedAt} item={data} />
      )}
    </div>
  );
}

// ── Detail and validation ──

export function KnowledgeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { data: k, error, isPending, refetch } = useKnowledge(id);
  if (isPending) return <div className="mx-auto flex max-w-4xl flex-col gap-5"><Skeleton className="h-40 rounded-2xl" /><Skeleton className="h-96 rounded-2xl" /></div>;
  if (error) {
    return (
      <div className="panel mx-auto max-w-4xl">
        {error instanceof ApiError && error.status === 404 ? (
          <EmptyState icon={FileQuestion} title="Knowledge item not found" description="It doesn't exist, or you don't have access to it." action={<Button variant="outline" nativeButton={false} render={<Link href="/knowledge" />}><ArrowLeft aria-hidden />Back to knowledge</Button>} />
        ) : (
          <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
        )}
      </div>
    );
  }
  return <Detail k={k} />;
}

function Detail({ k }: { k: KnowledgeDetail }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<"approve" | "validate" | "return" | "confirm" | "delete" | null>(null);
  const close = () => setDialog(null);
  const post = (path: string, body?: unknown) => api(`/knowledge/${k.id}/${path}`, { method: "POST", body });
  const done = { onSuccess: close };
  const structure = useCaseAction(() => post("structure"), "Arranged into a document. Review it, edit anything that reads wrong, then approve.");
  const approve = useCaseAction(() => post("approve"), "Approved. The successor has been asked to validate it.");
  const validate = useCaseAction(() => post("validate"), "Validated. The owner's manager has been asked to confirm.");
  const sendBack = useCaseAction((note: string) => post("return", { note }), "Sent back to the owner with your questions.");
  const confirm = useCaseAction(() => post("confirm"), "Confirmed. This knowledge is now verified.");
  const remove = useCaseAction(() => api(`/knowledge/${k.id}`, { method: "DELETE" }), "Draft deleted.");
  const status = KNOWLEDGE_STATUS[k.status];
  const structured = k.status !== "CAPTURED";
  const generatedBy = k.content.generatedBy === "ai" ? "AI" : "rules";

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-5">
      <Link href="/knowledge" className="flex w-fit items-center gap-1.5 rounded-md text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden />
        Knowledge
      </Link>

      <section className="panel flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-medium text-muted-foreground">
              {KNOWLEDGE_TYPE[k.type] ?? k.type}
              {k.responsibility ? ` · documents “${k.responsibility.name}”` : ""}
            </p>
            <h1 className="mt-0.5 text-2xl font-semibold tracking-tight text-balance">{k.title}</h1>
            {k.transition ? (
              <Link href={caseHref(k.transition.type, k.transition.id)} className="mt-1 inline-block text-xs font-medium text-status-risk hover:underline">
                Part of {k.owner.fullName.split(" ")[0]}&apos;s {TRANSITION[k.transition.type].label.toLowerCase()}
              </Link>
            ) : null}
          </div>
          <span className={cn(chip, "shrink-0", status.className)}>
            {k.status === "VERIFIED" ? <ShieldCheck className="mr-1 size-3.5" aria-hidden /> : null}
            {status.label}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <Link href={`/employees/${k.owner.id}`} className="flex items-center gap-2 font-medium hover:underline">
            <PersonAvatar name={k.owner.fullName} src={k.owner.avatarUrl} size="sm" />
            {k.owner.fullName}
          </Link>
          <ArrowRight className="size-4 text-muted-foreground" aria-label="hands over to" />
          {k.successor ? (
            <Link href={`/employees/${k.successor.id}`} className="flex items-center gap-2 font-medium hover:underline">
              <PersonAvatar name={k.successor.fullName} src={k.successor.avatarUrl} size="sm" />
              {k.successor.fullName}
            </Link>
          ) : (
            <span className="font-medium text-status-risk">No successor chosen</span>
          )}
          {k.can.setSuccessor ? <SuccessorPicker k={k} /> : null}
        </div>
        {k.successor && !k.successor.hasLogin && k.status !== "VERIFIED" ? <p className="text-xs text-status-risk">{k.successor.fullName} has no portal login yet, so they cannot validate this. Invite them from their profile.</p> : null}

        <Steps item={k} />
        {k.waitingOn ? <p className="text-sm text-muted-foreground">Waiting on {k.waitingOn}.</p> : <p className="text-sm text-status-ready">Verified{k.verifiedBy ? ` — confirmed by ${k.verifiedBy}` : ""}. Owner, successor and manager have each signed off.</p>}

        {k.reviewNote ? (
          <p role="alert" className="flex items-start gap-2 rounded-xl bg-status-risk/10 px-3.5 py-2.5 text-sm">
            <MessageCircleQuestion className="mt-0.5 size-4 shrink-0 text-status-risk" aria-hidden />
            <span>
              <span className="font-medium">{k.successor?.fullName ?? "The successor"} asked: </span>
              {k.reviewNote}
            </span>
          </p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          {k.can.structure ? (
            <Button disabled={structure.isPending} onClick={() => structure.mutate()}>
              {structure.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Sparkles aria-hidden />}
              Turn answers into a document
            </Button>
          ) : null}
          {k.can.approve && !editing ? <Button onClick={() => setDialog("approve")}><Check aria-hidden />Approve document</Button> : null}
          {k.can.editContent && !editing ? <Button variant="outline" onClick={() => setEditing(true)}><Pencil aria-hidden />Edit document</Button> : null}
          {k.can.validate ? <Button onClick={() => setDialog("validate")}><Check aria-hidden />I can work from this</Button> : null}
          {k.can.sendBack ? <Button variant="outline" onClick={() => setDialog("return")}><Undo2 aria-hidden />Send back with questions</Button> : null}
          {k.can.confirm ? <Button onClick={() => setDialog("confirm")}><ShieldCheck aria-hidden />Confirm as verified</Button> : null}
          {k.can.editAnswers ? <Button variant="ghost" nativeButton={false} render={<Link href={`/knowledge/${k.id}/edit`} />}><Pencil aria-hidden />Revise answers</Button> : null}
          {k.can.delete ? <Button variant="ghost" className="text-destructive" onClick={() => setDialog("delete")}><Trash2 aria-hidden />Delete draft</Button> : null}
        </div>
      </section>

      {structured ? (
        editing ? (
          <ContentEditor k={k} onDone={() => setEditing(false)} />
        ) : (
          <Panel title="Document" description={`Arranged from the owner's answers${generatedBy === "AI" ? " with AI" : ""}${k.content.editedByOwner ? ", then edited by the owner" : ""}. Nothing here was added that the owner did not write.`}>
            <div className="flex flex-col gap-5">
              {SECTIONS.map((s) => {
                const value = k.content[s.key];
                const empty = Array.isArray(value) ? value.length === 0 : !value;
                return (
                  <section key={s.key}>
                    <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{s.label}</h3>
                    {empty ? (
                      <p className="mt-1 text-sm text-muted-foreground italic">Not provided.</p>
                    ) : Array.isArray(value) ? (
                      s.key === "procedure" ? (
                        <ol className="mt-1.5 flex list-decimal flex-col gap-1 pl-5 text-sm">{value.map((v) => <li key={v}>{v}</li>)}</ol>
                      ) : s.key === "relatedSystems" ? (
                        <ul className="mt-1.5 flex flex-wrap gap-1.5">{value.map((v) => <li key={v} className={cn(chip, "bg-muted")}>{v}</li>)}</ul>
                      ) : (
                        <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-5 text-sm">{value.map((v) => <li key={v}>{v}</li>)}</ul>
                      )
                    ) : (
                      <p className="mt-1 text-sm whitespace-pre-wrap">{String(value)}</p>
                    )}
                  </section>
                );
              })}
            </div>
          </Panel>
        )
      ) : (
        <div className="panel">
          <EmptyState icon={Sparkles} title="Not a document yet" description="The answers are saved. Turning them into a document arranges them into sections for review." />
        </div>
      )}

      <details className="panel group">
        <summary className="flex min-h-12 items-center justify-between px-5 text-sm font-semibold">
          Original answers
          <span className="text-xs font-normal text-muted-foreground group-open:hidden">Show</span>
        </summary>
        <dl className="flex flex-col gap-4 px-5 pb-5">
          {k.questions.map((q) => (
            <div key={q.key}>
              <dt className="text-xs text-muted-foreground">{q.label}</dt>
              <dd className={cn("mt-0.5 text-sm whitespace-pre-wrap", !k.answers[q.key] && "text-muted-foreground italic")}>{k.answers[q.key] || "Not answered."}</dd>
            </div>
          ))}
        </dl>
      </details>

      <ConfirmDialog open={dialog === "approve"} onClose={close} title="Approve this document?" description={`You are saying this is correct and complete enough to hand over. ${k.successor ? `${k.successor.fullName} will be asked to validate it.` : "Choose a successor so someone can validate it."} You will not be able to edit it afterwards unless they send it back.`} confirmLabel="Approve" pending={approve.isPending} onConfirm={() => approve.mutate(undefined, done)} />
      <ConfirmDialog open={dialog === "validate"} onClose={close} title="Confirm you can work from this?" description="You are saying you have read it and could do this without the owner. If anything is unclear, send it back with questions instead." confirmLabel="Yes, I can" pending={validate.isPending} onConfirm={() => validate.mutate(undefined, done)} />
      <ReasonDialog open={dialog === "return"} onClose={close} title="Send back with questions" description={`${k.owner.fullName} will see your questions and can update the document.`} label="What is unclear or missing" confirmLabel="Send back" pending={sendBack.isPending} onConfirm={(note) => sendBack.mutate(note, done)} />
      <ConfirmDialog open={dialog === "confirm"} onClose={close} title="Confirm as verified?" description={`${k.owner.fullName} approved it and ${k.successor?.fullName ?? "the successor"} validated it. Your confirmation marks the handover of this knowledge as complete.`} confirmLabel="Confirm" pending={confirm.isPending} onConfirm={() => confirm.mutate(undefined, done)} />
      <ConfirmDialog open={dialog === "delete"} onClose={close} title="Delete this draft?" description="The answers and the document are removed. This cannot be undone." confirmLabel="Delete draft" destructive pending={remove.isPending} onConfirm={() => remove.mutate(undefined, { onSuccess: () => router.push("/knowledge") })} />
    </div>
  );
}

function SuccessorPicker({ k }: { k: KnowledgeDetail }) {
  const [open, setOpen] = useState(false);
  const options = useCaptureOptions();
  const save = useCaseAction((successorId: string | null) => api(`/knowledge/${k.id}/successor`, { method: "PUT", body: { successorId } }), "Successor updated.");
  if (!open) return <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>{k.successor ? "Change" : "Choose successor"}</Button>;
  return (
    <NativeSelect aria-label="Successor" className="h-9 w-64" autoFocus defaultValue={k.successor?.id ?? ""} disabled={save.isPending || options.isPending} onBlur={() => !save.isPending && setOpen(false)} onChange={(e) => save.mutate(e.target.value || null, { onSuccess: () => setOpen(false) })}>
      <option value="">No successor</option>
      {options.data?.people.filter((p) => p.id !== k.owner.id).map((p) => <option key={p.id} value={p.id}>{p.fullName} — {p.jobTitle}</option>)}
    </NativeSelect>
  );
}

/** The owner's review: every section is editable. Lists are one item per line. */
function ContentEditor({ k, onDone }: { k: KnowledgeDetail; onDone: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(SECTIONS.map((s) => { const v = k.content[s.key]; return [s.key, Array.isArray(v) ? v.join("\n") : typeof v === "string" ? v : ""]; })));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useCaseAction(
    () => api(`/knowledge/${k.id}/content`, { method: "PUT", body: Object.fromEntries(SECTIONS.map((s) => [s.key, s.list ? values[s.key]!.split("\n").map((x) => x.trim()).filter(Boolean) : values[s.key]])) }),
    "Document saved.",
  );
  return (
    <form
      noValidate
      className="panel flex flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!values.summary?.trim()) return setErrors({ summary: "Add a summary." });
        save.mutate(undefined, { onSuccess: onDone, onError: (err) => err instanceof ApiError && err.fields && setErrors(err.fields) });
      }}
    >
      <div>
        <h2 className="text-sm font-semibold">Edit document</h2>
        <p className="text-xs text-muted-foreground">Fix anything that reads wrong. For lists, put one item on each line.</p>
      </div>
      {SECTIONS.map((s) => (
        <Field key={s.key} label={s.label} required={s.key === "summary"} error={errors[s.key]} hint={s.list ? "One per line." : undefined}>
          <Textarea rows={s.list ? 4 : s.key === "summary" ? 2 : 3} maxLength={4000} value={values[s.key] ?? ""} onChange={(e) => setValues({ ...values, [s.key]: e.target.value })} />
        </Field>
      ))}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={save.isPending} onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save document</Button>
      </div>
    </form>
  );
}
