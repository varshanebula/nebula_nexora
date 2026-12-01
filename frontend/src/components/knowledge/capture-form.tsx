"use client";

import { CircleAlert, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, errorMessage } from "@/lib/api";
import { KNOWLEDGE_TYPE, QUESTION_HINT, useCaptureOptions, type KnowledgeDetail } from "@/lib/knowledge";
import { useCaseAction } from "@/lib/transitions";

/** Guided capture: a title, what it relates to, and the twelve questions. Pass `item` to revise an existing capture. */
export function CaptureForm({ item }: { item?: KnowledgeDetail }) {
  const router = useRouter();
  const params = useSearchParams();
  const options = useCaptureOptions();
  const [title, setTitle] = useState(item?.title ?? "");
  const [type, setType] = useState(item?.type ?? "OPERATIONAL_PROCEDURE");
  const [responsibilityId, setResponsibilityId] = useState(item?.responsibility?.id ?? params.get("responsibility") ?? "");
  const [successorId, setSuccessorId] = useState(item?.successor?.id ?? "");
  const [answers, setAnswers] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(item?.answers ?? {}).map(([k, v]) => [k, v ?? ""])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const save = useCaseAction(
    () =>
      item
        ? api<{ id?: string }>(`/knowledge/${item.id}`, { method: "PUT", body: { title, type, answers } })
        : api<{ id?: string }>("/knowledge", { method: "POST", body: { title, type, responsibilityId: responsibilityId || null, successorId: successorId || null, answers } }),
    item ? "Answers saved. Structure them again to refresh the document." : "Captured. Next, turn your answers into a document.",
  );

  if (options.isPending) return <Skeleton className="h-[40rem] w-full rounded-2xl" />;
  if (options.error) return <div className="panel"><ErrorState message={errorMessage(options.error)} onRetry={() => options.refetch()} /></div>;
  const { questions, responsibilities, people } = options.data;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (title.trim().length < 4) found.title = "Give this a clear title.";
    for (const q of questions) if (q.required && (answers[q.key]?.trim().length ?? 0) < 10) found[`answers.${q.key}`] = "Please answer this in a sentence or two.";
    setErrors(found);
    setFormError(Object.keys(found).length ? "Some answers need a little more. They are marked below." : null);
    if (Object.keys(found).length) {
      // Take the person to the first thing that needs fixing.
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    save.mutate(undefined, {
      onSuccess: (data) => router.push(`/knowledge/${item?.id ?? (data as { id: string }).id}`),
      onError: (err) => {
        if (err instanceof ApiError && err.fields) setErrors(err.fields);
        setFormError(errorMessage(err));
      },
    });
  }

  const answered = questions.filter((q) => (answers[q.key]?.trim().length ?? 0) > 0).length;
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5">
      {formError ? (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {formError}
        </p>
      ) : null}

      <fieldset className="panel grid grid-cols-1 gap-x-5 gap-y-4 p-5 sm:grid-cols-2">
        <legend className="sr-only">What this is about</legend>
        <Field label="Title" required error={errors.title} className="sm:col-span-2" hint="What someone would search for, e.g. “How month-end close is run”.">
          <Input className="h-10" maxLength={140} autoFocus={!item} value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Kind of knowledge" required>
          <NativeSelect value={type} onChange={(e) => setType(e.target.value)}>
            {Object.entries(KNOWLEDGE_TYPE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </NativeSelect>
        </Field>
        {item ? null : (
          <>
            <Field label="Responsibility it documents" error={errors.responsibilityId} hint={responsibilities.length ? "Optional. Links this to the handover of that responsibility." : "You have no recorded responsibilities, so this stands on its own."}>
              <NativeSelect value={responsibilityId} disabled={!responsibilities.length} onChange={(e) => setResponsibilityId(e.target.value)}>
                <option value="">Not tied to one responsibility</option>
                {responsibilities.map((r) => <option key={r.id} value={r.id}>{r.name}{r.needsDocumentation && r.knowledgeItems === 0 ? " — needs documenting" : ""}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Who will take this over" error={errors.successorId} className="sm:col-span-2" hint="They will be asked to confirm they can work from what you write. You can choose later.">
              <NativeSelect value={successorId} onChange={(e) => setSuccessorId(e.target.value)}>
                <option value="">{responsibilityId ? "Use the successor of that responsibility, if any" : "Decide later"}</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.fullName} — {p.jobTitle}</option>)}
              </NativeSelect>
            </Field>
          </>
        )}
      </fieldset>

      <fieldset className="panel flex flex-col gap-5 p-5">
        <legend className="sr-only">Questions</legend>
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-semibold" aria-hidden>Tell us how it works</p>
          <p className="text-xs text-muted-foreground tabular-nums">{answered} of {questions.length} answered</p>
        </div>
        <p className="-mt-3 text-sm text-muted-foreground">Write the way you would explain it to a colleague. Skip what does not apply — empty answers are shown as gaps, not filled in for you.</p>
        {questions.map((q, i) => (
          <Field key={q.key} label={`${i + 1}. ${q.label}`} required={q.required} error={errors[`answers.${q.key}`]} hint={QUESTION_HINT[q.key]}>
            <Textarea rows={q.key === "howItWorks" ? 5 : 3} maxLength={4000} value={answers[q.key] ?? ""} onChange={(e) => { setAnswers({ ...answers, [q.key]: e.target.value }); if (errors[`answers.${q.key}`]) setErrors({ ...errors, [`answers.${q.key}`]: "" }); }} />
          </Field>
        ))}
      </fieldset>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" size="lg" className="h-10" nativeButton={false} render={<Link href={item ? `/knowledge/${item.id}` : "/knowledge"} />}>
          Cancel
        </Button>
        <Button type="submit" size="lg" className="h-10 sm:min-w-40" disabled={save.isPending}>
          {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {save.isPending ? "Saving…" : item ? "Save answers" : "Save capture"}
        </Button>
      </div>
    </form>
  );
}
