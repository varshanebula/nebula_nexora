"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, CircleCheck, FileWarning, Lightbulb, Loader2, Pencil, UserRoundX } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ConfirmDialog, ReasonDialog } from "@/components/shared/dialogs";
import { Field } from "@/components/shared/field";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, ApiError } from "@/lib/api";
import { useEmployeeOptions } from "@/lib/employees";
import { destination, FREQUENCY, PLAN, PRIORITY, type Responsibility, type Suggestions, type TransferPlan } from "@/lib/responsibilities";
import { useCaseAction } from "@/lib/transitions";
import { cn } from "@/lib/utils";

const chip = "inline-flex h-6 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap";

/** Plan → Handed over → Validated. Ownership only moves at the last step. */
function Steps({ r }: { r: Responsibility }) {
  const planned = r.transferPlan !== "UNDECIDED";
  const handed = r.handoverStatus === "HANDED_OVER";
  const validated = r.validationStatus === "VALIDATED";
  const steps = [
    { label: "Plan", done: planned },
    { label: "Handed over", done: handed },
    { label: "Validated", done: validated },
  ];
  const current = steps.findIndex((s) => !s.done);
  return (
    <ol className="flex items-center gap-1.5" aria-label="Handover progress">
      {steps.map((s, i) => (
        <li key={s.label} className="flex items-center gap-1.5" aria-current={i === current ? "step" : undefined}>
          {i > 0 ? <span className={cn("h-px w-3 sm:w-5", steps[i - 1]!.done ? "bg-status-ready" : "bg-border")} aria-hidden /> : null}
          <span className={cn("flex items-center gap-1 text-xs font-medium whitespace-nowrap", s.done ? "text-status-ready" : i === current ? "text-foreground" : "text-muted-foreground")}>
            {s.done ? <CircleCheck className="size-3.5" aria-hidden /> : <span className={cn("size-3.5 rounded-full border-2", i === current ? "border-primary" : "border-border")} aria-hidden />}
            {s.label}
            <span className="sr-only">{s.done ? " (done)" : i === current ? " (next)" : ""}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** One responsibility in motion: who has it, where it is going, how far along, and what you can do next. */
export function HandoverCard({ r, showFrom = false }: { r: Responsibility; showFrom?: boolean }) {
  const [planning, setPlanning] = useState(false);
  const [dialog, setDialog] = useState<"handover" | "validate" | "validate-behalf" | null>(null);
  const close = () => setDialog(null);
  const handOver = useCaseAction(() => api(`/responsibilities/${r.id}/handover`, { method: "POST" }), "Marked as handed over. Whoever takes it on has been asked to validate.");
  const validate = useCaseAction((note?: string) => api(`/responsibilities/${r.id}/validate`, { method: "POST", body: { note } }), "Handover validated. Ownership has moved.");
  const validated = r.validationStatus === "VALIDATED";
  const noSuccessor = r.transferPlan === "UNDECIDED" || r.transferPlan === "UNASSIGNED";
  const to = destination(r);

  return (
    <li className="rounded-xl border bg-muted/30 p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <h4 className="text-sm font-semibold">{r.name}</h4>
        <div className="flex flex-wrap gap-1.5">
          <span className={cn(chip, PRIORITY[r.priority].className)}>{PRIORITY[r.priority].label}</span>
          {r.needsDocumentation && r.knowledgeItems === 0 ? (
            <span className={cn(chip, "bg-status-risk/12 text-status-risk")}>
              <FileWarning className="mr-1 size-3.5" aria-hidden />
              Undocumented
            </span>
          ) : null}
        </div>
      </div>
      {r.description ? <p className="mt-1 text-sm text-muted-foreground">{r.description}</p> : null}

      <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-2 text-sm">
        {showFrom && r.transition ? <span className="font-medium">{r.transition.employeeName}</span> : null}
        {showFrom ? <ArrowRight className="size-4 text-muted-foreground" aria-label="to" /> : <span className="text-xs text-muted-foreground">{validated ? "Now with" : "Going to"}</span>}
        {r.successors.length ? (
          r.successors.map((s) => (
            <Link key={s.id} href={`/employees/${s.id}`} className="flex items-center gap-1.5 font-medium hover:underline">
              <PersonAvatar name={s.fullName} src={s.avatarUrl} size="sm" />
              {s.fullName}
            </Link>
          ))
        ) : (
          <span className={cn("flex items-center gap-1.5 font-medium", noSuccessor && "text-status-risk")}>
            {noSuccessor ? <UserRoundX className="size-4" aria-hidden /> : null}
            {to}
          </span>
        )}
        <span className="text-xs text-muted-foreground">· {FREQUENCY[r.frequency] ?? r.frequency}</span>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <Steps r={r} />
        <div className="flex flex-wrap gap-2">
          {r.can.plan ? (
            <Button size="sm" variant={r.transferPlan === "UNDECIDED" ? "default" : "outline"} onClick={() => setPlanning(true)}>
              {r.transferPlan === "UNDECIDED" ? null : <Pencil aria-hidden />}
              {r.transferPlan === "UNDECIDED" ? "Decide plan" : "Change plan"}
            </Button>
          ) : null}
          {r.can.handOver ? (
            <Button size="sm" onClick={() => setDialog("handover")}>
              Mark handed over
            </Button>
          ) : null}
          {r.can.validate ? (
            <Button size="sm" onClick={() => setDialog(r.can.validatesAsSuccessor ? "validate" : "validate-behalf")}>
              <Check aria-hidden />
              {r.can.validatesAsSuccessor ? "Validate handover" : r.transferPlan === "UNASSIGNED" ? "Accept as unassigned" : "Validate on their behalf"}
            </Button>
          ) : null}
        </div>
      </div>
      {r.needsDocumentation && r.knowledgeItems === 0 && r.can.handOver ? (
        <p className="mt-2 text-xs text-status-risk">
          How this is done is not written down.{" "}
          <Link href={`/knowledge/new?responsibility=${r.id}`} className="font-medium underline">
            Capture it
          </Link>{" "}
          before it is handed over.
        </p>
      ) : null}
      {validated && r.validatedBy ? <p className="mt-2 text-xs text-muted-foreground">Validated by {r.validatedBy}. Ownership has moved.</p> : null}

      <PlanDialog r={r} open={planning} onClose={() => setPlanning(false)} />
      <ConfirmDialog open={dialog === "handover"} onClose={close} title="Mark as handed over?" description={`This says the handover of “${r.name}” to ${to.toLowerCase() === "unassigned" ? "nobody (unassigned)" : to} is done. It still has to be validated before ownership moves.`} confirmLabel="Mark handed over" pending={handOver.isPending} onConfirm={() => handOver.mutate(undefined, { onSuccess: close })} />
      <ConfirmDialog open={dialog === "validate"} onClose={close} title="Validate this handover?" description={`You confirm you have what you need to take on “${r.name}”. You become its owner.`} confirmLabel="Validate" pending={validate.isPending} onConfirm={() => validate.mutate(undefined, { onSuccess: close })} />
      <ReasonDialog
        open={dialog === "validate-behalf"}
        onClose={close}
        title={r.transferPlan === "UNASSIGNED" ? "Accept this as unassigned?" : "Validate on their behalf?"}
        description={r.transferPlan === "UNASSIGNED" ? `Nobody will own “${r.name}”. This is recorded as an accepted gap.` : `Normally ${to} validates this themselves. Ownership moves as soon as you confirm.`}
        label={r.transferPlan === "UNASSIGNED" ? "Why this is acceptable" : "Why you are validating for them"}
        confirmLabel="Confirm"
        pending={validate.isPending}
        onConfirm={(note) => validate.mutate(note, { onSuccess: close })}
      />
    </li>
  );
}

function PlanDialog({ r, open, onClose }: { r: Responsibility; open: boolean; onClose: () => void }) {
  const options = useEmployeeOptions();
  const suggestions = useQuery({ queryKey: ["responsibilities", "suggestions", r.id], queryFn: () => api<Suggestions>(`/responsibilities/${r.id}/suggestions`), enabled: open });
  const [plan, setPlan] = useState<TransferPlan>(r.transferPlan);
  const [people, setPeople] = useState<string[]>(r.successors.map((s) => s.id));
  const [team, setTeam] = useState(r.teamDepartment?.id ?? "");
  const [needsDoc, setNeedsDoc] = useState(r.needsDocumentation);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setPlan(r.transferPlan === "UNDECIDED" ? "TRANSFER" : r.transferPlan);
      setPeople(r.successors.map((s) => s.id));
      setTeam(r.teamDepartment?.id ?? "");
      setNeedsDoc(r.needsDocumentation);
      setErrors({});
    }
  }
  const save = useCaseAction(
    () => api(`/responsibilities/${r.id}/plan`, { method: "PUT", body: { transferPlan: plan, successorIds: plan === "TRANSFER" ? people.slice(0, 1) : plan === "SPLIT" ? people : [], teamDepartmentId: plan === "TEAM" ? team : null, needsDocumentation: needsDoc } }),
    "Plan saved.",
  );
  const single = plan === "TRANSFER";
  const pick = (id: string) => setPeople((p) => (single ? [id] : p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const choices = options.data?.people.filter((p) => p.id !== r.owner?.id) ?? [];
  const name = (id: string) => choices.find((p) => p.id === id)?.fullName ?? suggestions.data?.suggestions.find((s) => s.id === id)?.fullName ?? "Selected";

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (plan === "TRANSFER" && people.length !== 1) found.successorIds = "Choose one person to take this on.";
    if (plan === "SPLIT" && people.length < 2) found.successorIds = "Choose at least two people to share this.";
    if (plan === "TEAM" && !team) found.teamDepartmentId = "Choose the team that takes this on.";
    setErrors(found);
    if (Object.keys(found).length) return;
    save.mutate(undefined, { onSuccess: onClose, onError: (err) => err instanceof ApiError && err.fields && setErrors(err.fields) });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>What happens to “{r.name}”?</DialogTitle>
            <DialogDescription>Ownership only moves once the handover is done and validated.</DialogDescription>
          </DialogHeader>

          <div role="radiogroup" aria-label="Plan" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(["TRANSFER", "SPLIT", "TEAM", "UNASSIGNED"] as const).map((p) => (
              <button key={p} type="button" role="radio" aria-checked={plan === p} onClick={() => { setPlan(p); setErrors({}); if (p === "TRANSFER") setPeople((x) => x.slice(0, 1)); }} className={cn("min-h-11 rounded-xl border px-3 py-2.5 text-left transition-colors duration-150", plan === p ? "border-primary/60 bg-primary/5" : "hover:bg-accent/40")}>
                <span className="block text-sm font-medium">{PLAN[p].label}</span>
                <span className="block text-xs text-muted-foreground">{PLAN[p].hint}</span>
              </button>
            ))}
          </div>

          {plan === "TRANSFER" || plan === "SPLIT" ? (
            <>
              <section aria-labelledby={`sugg-${r.id}`} className="rounded-xl border bg-muted/40 p-3">
                <h3 id={`sugg-${r.id}`} className="flex items-center gap-1.5 text-xs font-semibold">
                  <Lightbulb className="size-3.5 text-primary" aria-hidden />
                  Suggested — you decide
                </h3>
                {suggestions.isPending ? (
                  <Skeleton className="mt-2 h-16 w-full" />
                ) : suggestions.error ? (
                  <p className="mt-1.5 text-xs text-muted-foreground">Suggestions are unavailable. Choose from the full list below.</p>
                ) : suggestions.data.suggestions.length === 0 ? (
                  <p className="mt-1.5 text-xs text-muted-foreground">{suggestions.data.missing}</p>
                ) : (
                  <>
                    <ul className="mt-2 flex flex-col gap-1">
                      {suggestions.data.suggestions.map((s) => {
                        const on = people.includes(s.id);
                        return (
                          <li key={s.id}>
                            <button type="button" aria-pressed={on} onClick={() => pick(s.id)} className={cn("flex min-h-11 w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors duration-150", on ? "bg-primary/10 ring-1 ring-primary/40" : "hover:bg-accent/50")}>
                              <PersonAvatar name={s.fullName} src={s.avatarUrl} />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-medium">{s.fullName} <span className="font-normal text-muted-foreground">· {s.jobTitle}</span></span>
                                <span className="block truncate text-xs text-muted-foreground">{s.reasons.join(" · ")} · holds {s.load} already{s.plannedPercent ? ` · ${s.plannedPercent}% planned on projects` : ""}</span>
                              </span>
                              {on ? <Check className="size-4 shrink-0 text-primary" aria-hidden /> : null}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    <p className="mt-2 text-xs text-muted-foreground">{suggestions.data.basis}</p>
                  </>
                )}
              </section>
              <Field label={single ? "Successor" : "Add someone else"} error={errors.successorIds} hint={single ? undefined : "Pick as many as needed; the first is the primary owner."}>
                <NativeSelect value={single ? (people[0] ?? "") : ""} onChange={(e) => e.target.value && pick(e.target.value)}>
                  <option value="">{single ? "Select a person" : "Select a person to add"}</option>
                  {choices.filter((p) => single || !people.includes(p.id)).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName} — {p.jobTitle}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              {!single && people.length ? (
                <ul className="flex flex-wrap gap-1.5" aria-label="Chosen people">
                  {people.map((id, i) => (
                    <li key={id}>
                      <button type="button" onClick={() => pick(id)} aria-label={`Remove ${name(id)}`} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-muted px-3 text-sm hover:bg-accent pointer-coarse:h-11">
                        {name(id)}
                        {i === 0 ? <span className="text-xs text-muted-foreground">(primary)</span> : null}
                        <span aria-hidden>×</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : null}

          {plan === "TEAM" ? (
            <Field label="Team" required error={errors.teamDepartmentId}>
              <NativeSelect value={team} onChange={(e) => setTeam(e.target.value)}>
                <option value="">Select a department</option>
                {options.data?.departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          ) : null}
          {plan === "UNASSIGNED" ? <p className="rounded-xl bg-status-risk/10 px-3 py-2.5 text-sm text-status-risk">Nobody will own this. You will be asked to explain why that is acceptable when the handover is validated.</p> : null}

          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
            <input type="checkbox" className="size-4 accent-primary" checked={needsDoc} onChange={(e) => setNeedsDoc(e.target.checked)} />
            <span>
              <span className="font-medium">Needs documentation</span>
              <span className="text-muted-foreground"> — how this is done is not written down yet</span>
            </span>
          </label>

          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Save plan
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
