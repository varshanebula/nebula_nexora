"use client";

import { ArrowLeft, ArrowRight, CalendarDays, Check, CircleCheck, FileText, FolderSearch, Info, Loader2, OctagonX, Plus, Send, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { DetailsSection } from "@/components/details/details-section";
import { InviteButton } from "@/components/employees/invite";
import { ConfirmDialog, ReasonDialog } from "@/components/shared/dialogs";
import { Panel } from "@/components/shared/panel";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { ReadinessBadge, ReadinessBar } from "@/components/shared/readiness";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useCan } from "@/lib/auth";
import { useEmployeeOptions } from "@/lib/employees";
import { formatDate, timeAgo } from "@/lib/format";
import { INTERNAL_KIND, TRANSITION } from "@/lib/labels";
import { CASE_STATUS, OWNER_ROLE, REQUIREMENT_KIND, useCase, type OwnerRole, useCaseAction, type CaseDetail as Case, type Issue, type RequirementKind } from "@/lib/transitions";
import { cn } from "@/lib/utils";
import { DocumentList, UploadButton } from "./documents";
import { AccessPanel, AssetsPanel, CriticalPath, ImpactSummary, MovePanel, ResponsibilitiesPanel } from "./impact-panels";
import { TaskPanel } from "./task-list";

const chip = "inline-flex h-6 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap";

export function CaseDetail({ backHref, backLabel }: { backHref: string; backLabel: string }) {
  const { id } = useParams<{ id: string }>();
  const { data: c, error, isPending, refetch } = useCase(id);

  if (isPending) {
    return (
      <div className="flex flex-col gap-5" aria-busy aria-label="Loading transition">
        <Skeleton className="h-36 rounded-2xl" />
        <div className="grid gap-5 lg:grid-cols-3">
          <Skeleton className="h-96 rounded-2xl lg:col-span-2" />
          <Skeleton className="h-96 rounded-2xl" />
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="panel">
        {error instanceof ApiError && error.status === 404 ? (
          <EmptyState
            icon={FolderSearch}
            title="Transition not found"
            description="It doesn't exist, or you don't have access to it."
            action={
              <Button variant="outline" nativeButton={false} render={<Link href={backHref} />}>
                <ArrowLeft aria-hidden />
                {backLabel}
              </Button>
            }
          />
        ) : (
          <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <Link href={backHref} className="flex w-fit items-center gap-1.5 rounded-md text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden />
        {backLabel}
      </Link>
      <Header c={c} />
      <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-3">
        <div className="flex flex-col gap-5 lg:col-span-2">
          {c.readiness ? <ReadinessPanel c={c} /> : null}
          <MovePanel c={c} />
          <ImpactSummary c={c} />
          {c.type !== "ONBOARDING" ? <ResponsibilitiesPanel c={c} /> : null}
          <AccessPanel c={c} />
          {c.type === "ONBOARDING" && c.status !== "CANCELLED" ? <DetailsSection employeeId={c.employee.id} mode="staff" /> : null}
          <TaskPanel c={c} />
        </div>
        <div className="flex flex-col gap-5">
          <PeoplePanel c={c} />
          <CriticalPath c={c} />
          {c.assets && (c.type === "OFFBOARDING" || c.assets.items.length) ? <AssetsPanel assets={c.assets} employeeId={c.employee.id} description={c.type === "OFFBOARDING" ? "Each must be returned or written off before the departure can be completed." : undefined} /> : null}
          {c.type === "ONBOARDING" ? <FirstDayPanel c={c} /> : null}
          <RequirementsPanel c={c} />
          <Panel title="Documents" description="Files for this transition that aren't tied to a task" action={c.permissions.edit ? <UploadButton target={{ transitionCaseId: c.id }} label="Upload" /> : undefined}>
            {c.documents.length ? <DocumentList documents={c.documents} /> : <p className="text-sm text-muted-foreground">No documents yet. Task evidence is listed under each task.</p>}
          </Panel>
          <Panel title="History">
            {c.activity.length ? (
              <ol className="flex flex-col">
                {c.activity.map((a) => (
                  <li key={a.id} className="flex items-start gap-3 py-2 not-last:border-b">
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary/70" aria-hidden />
                    <div className="min-w-0 flex-1 text-sm">
                      <p>{a.summary}</p>
                      {a.note ? <p className="mt-0.5 text-xs text-muted-foreground">“{a.note}”</p> : null}
                      <time dateTime={a.createdAt} className="text-xs text-muted-foreground">
                        {timeAgo(a.createdAt)}
                      </time>
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing recorded yet.</p>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}

// ── Header and lifecycle ──

type Lifecycle = "submit" | "activate" | "complete" | "reject" | "cancel" | null;

function Header({ c }: { c: Case }) {
  const [dialog, setDialog] = useState<Lifecycle>(null);
  const canInvite = useCan("employees:update");
  const t = TRANSITION[c.type];
  const status = CASE_STATUS[c.status];
  const name = c.employee.fullName;
  const kind = c.type === "INTERNAL" && c.internalKind ? INTERNAL_KIND[c.internalKind] : t.label;
  const close = () => setDialog(null);
  const post = (path: string, body?: unknown) => api(`/transitions/${c.id}/${path}`, { method: "POST", body });
  const done = { onSuccess: close };

  const submit = useCaseAction(() => post("submit"), "Submitted for approval.");
  const activate = useCaseAction(() => post("activate"), `Workflow activated. Task owners have been notified.`);
  const complete = useCaseAction(() => post("complete"), `${kind} completed.`);
  const reject = useCaseAction((reason: string) => post("reject", { reason }), "Sent back to draft.");
  const cancel = useCaseAction((reason: string) => post("cancel", { reason }), `${kind} cancelled.`);

  const unassigned = c.tasks.filter((x) => !x.assignee).length;
  const pending = c.status === "PENDING_APPROVAL";
  const p = c.permissions;
  const blockedFromCompleting = c.completion && (!c.completion.ready ? "Not ready yet: every critical task must be complete and nothing blocked." : !c.completion.dateReached ? `Can be completed on ${formatDate(c.targetDate)}.` : null);

  return (
    <section className="panel flex flex-col gap-4 p-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <PersonAvatar name={name} src={c.employee.avatarUrl} size="lg" className="size-14" />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <t.icon className="size-3.5" aria-hidden />
            {kind}
            {c.templateName ? ` · ${c.templateName}` : ""}
          </p>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <h1 className="text-2xl font-semibold tracking-tight">
              <Link href={`/employees/${c.employee.id}`} className="hover:underline">
                {name}
              </Link>
            </h1>
            <span className={cn(chip, status.className)}>{status.label}</span>
            {c.readiness ? <ReadinessBadge status={c.readiness.status} /> : null}
            {c.isDemo ? <span className={cn(chip, "border border-status-risk/30 text-status-risk")}>Demo record</span> : null}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {c.employee.jobTitle}
            {c.employee.department ? ` · ${c.employee.department}` : ""}
          </p>
          <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <CalendarDays className="size-4" aria-hidden />
              {t.milestone} {formatDate(c.targetDate)}
              {c.readiness ? ` (${t.verb(c.readiness.daysToTarget).toLowerCase()})` : ""}
            </span>
            {c.createdBy ? <span>Created by {c.createdBy}</span> : null}
            {c.approvedBy ? <span>Approved by {c.approvedBy}</span> : null}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {p.submit ? (
            <Button variant={p.activate ? "outline" : "default"} size="lg" onClick={() => setDialog("submit")}>
              <Send aria-hidden />
              Submit for approval
            </Button>
          ) : null}
          {p.activate && pending ? (
            <Button variant="outline" size="lg" onClick={() => setDialog("reject")}>
              Send back
            </Button>
          ) : null}
          {p.activate ? (
            <Button size="lg" onClick={() => setDialog("activate")}>
              <Check aria-hidden />
              {pending ? "Approve and activate" : "Activate now"}
            </Button>
          ) : null}
          {p.complete ? (
            <Button size="lg" disabled={!!blockedFromCompleting} onClick={() => setDialog("complete")}>
              <CircleCheck aria-hidden />
              Complete {t.label.toLowerCase()}
            </Button>
          ) : null}
          {p.cancel ? (
            <Button variant="ghost" size="lg" onClick={() => setDialog("cancel")}>
              <X aria-hidden />
              Cancel
            </Button>
          ) : null}
        </div>
      </div>

      {c.status === "DRAFT" || pending ? (
        <p className="flex items-start gap-2 rounded-xl bg-muted/60 px-3.5 py-2.5 text-sm">
          <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span>
            {pending ? "Waiting for approval. Nothing has been sent to task owners yet." : "This is a draft. Nobody has been notified and tasks can't be worked on until it's activated."}
            {unassigned ? (
              <span className="font-medium text-status-risk">
                {" "}
                {unassigned} task{unassigned === 1 ? " has" : "s have"} no owner — assign {unassigned === 1 ? "it" : "them"} so nothing is missed.
              </span>
            ) : null}
          </span>
        </p>
      ) : null}
      {p.complete && blockedFromCompleting ? <p className="text-xs text-muted-foreground">{blockedFromCompleting}</p> : null}
      {!c.employee.hasLogin && c.status !== "COMPLETED" && c.status !== "CANCELLED" ? (
        <div className="flex flex-col gap-3 rounded-xl border border-dashed px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm">
            <span className="font-medium">{name.split(" ")[0]} can&apos;t sign in yet.</span>{" "}
            <span className="text-muted-foreground">Invite them so they can submit their details and do their own tasks.</span>
          </p>
          {canInvite ? <InviteButton employeeId={c.employee.id} name={name} size="sm" /> : <span className="text-xs text-muted-foreground">People Operations can invite them.</span>}
        </div>
      ) : null}

      <ConfirmDialog open={dialog === "submit"} onClose={close} title="Submit for approval?" description={`An approver will review the ${t.label.toLowerCase()} for ${name}. You can keep editing until it is approved.`} confirmLabel="Submit" pending={submit.isPending} onConfirm={() => submit.mutate(undefined, done)} />
      <ConfirmDialog
        open={dialog === "activate"}
        onClose={close}
        title={pending ? "Approve and activate?" : "Activate this workflow?"}
        description={`${c.tasks.length} tasks become active and their owners are notified.${unassigned ? ` ${unassigned} task${unassigned === 1 ? " is" : "s are"} still unassigned.` : ""}`}
        confirmLabel="Activate"
        pending={activate.isPending}
        onConfirm={() => activate.mutate(undefined, done)}
      />
      <ConfirmDialog
        open={dialog === "complete"}
        onClose={close}
        title={`Complete ${t.label.toLowerCase()} for ${name}?`}
        description={
          <>
            All critical requirements are met.
            {c.completion?.openOptionalTasks ? ` ${c.completion.openOptionalTasks} optional task${c.completion.openOptionalTasks === 1 ? "" : "s"} still open will be closed as skipped.` : ""}
            {c.type === "ONBOARDING" ? ` ${name} will be marked as an active employee.` : ""} The full history is kept.
          </>
        }
        confirmLabel="Complete"
        pending={complete.isPending}
        onConfirm={() => complete.mutate(undefined, done)}
      />
      <ReasonDialog open={dialog === "reject"} onClose={close} title="Send back for changes?" description="It returns to draft. Nothing is deleted." hint="Shared with the person who submitted it." confirmLabel="Send back" minLength={3} pending={reject.isPending} onConfirm={(r) => reject.mutate(r, done)} />
      <ReasonDialog open={dialog === "cancel"} onClose={close} title={`Cancel this ${t.label.toLowerCase()}?`} description="Open tasks stop. The record and its history are kept, and this can't be undone." confirmLabel={`Cancel ${t.label.toLowerCase()}`} destructive minLength={3} pending={cancel.isPending} onConfirm={(r) => cancel.mutate(r, done)} />
    </section>
  );
}

// ── Readiness ──

function IssueItem({ issue }: { issue: Issue }) {
  const blocker = issue.severity === "critical";
  const Icon = blocker ? OctagonX : TriangleAlert;
  return (
    <li className="flex items-start gap-2.5 rounded-xl border bg-muted/40 p-3">
      <Icon className={cn("mt-0.5 size-4 shrink-0", blocker ? "text-status-blocked" : "text-status-risk")} aria-hidden />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium">{issue.taskTitle}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{issue.reason}</p>
        {issue.dependencyChain.length > 1 ? (
          <p className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            <span className="sr-only">Dependency chain:</span>
            {issue.dependencyChain.map((step, n) => (
              <span key={step} className="flex items-center gap-1">
                {n > 0 ? <ArrowRight className="size-3" aria-hidden /> : null}
                <span className={cn(n === 0 && "font-medium text-status-blocked")}>{step}</span>
              </span>
            ))}
          </p>
        ) : null}
        <p className="mt-1.5 text-xs">
          <span className="text-muted-foreground">Responsible: </span>
          {issue.responsible ? <span className="font-medium">{issue.responsible}</span> : <span className="font-medium text-status-risk">Unassigned</span>}
          <span className="text-muted-foreground"> ({OWNER_ROLE[issue.ownerRole as OwnerRole] ?? issue.ownerRole})</span>
        </p>
      </div>
    </li>
  );
}

function ReadinessPanel({ c }: { c: Case }) {
  const r = c.readiness!;
  const lowRisks = r.risks.filter((x) => x.severity === "low");
  const highRisks = r.risks.filter((x) => x.severity !== "low");
  const facts = [
    { label: "Critical requirements", value: `${r.criticalCompleted} of ${r.criticalTotal}`, warn: false },
    { label: "All tasks", value: `${r.completedTasks} of ${r.totalTasks}`, warn: false },
    { label: "Overdue", value: String(r.overdueTasks), warn: r.overdueTasks > 0 },
  ];
  const summary = {
    READY: "Every critical requirement is complete and nothing is blocked.",
    IN_PROGRESS: "On track. No blockers or deadline risks.",
    AT_RISK: "Something is late or close to the deadline.",
    BLOCKED: "A critical requirement cannot proceed.",
  }[r.status];

  return (
    <Panel title="Readiness" description={`${summary} Calculated by the system from tasks, dependencies and dates.`} action={<ReadinessBadge status={r.status} />}>
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
        <div className="shrink-0">
          <p className="text-4xl leading-none font-semibold tracking-tight tabular-nums">
            {r.score}
            <span className="text-xl text-muted-foreground">%</span>
          </p>
          <p className="mt-1 text-xs text-muted-foreground">weighted completion</p>
        </div>
        <div className="min-w-0 flex-1">
          <ReadinessBar score={r.score} status={r.status} label="Readiness score" />
          <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
            {facts.map((f) => (
              <div key={f.label}>
                <dt className="text-xs text-muted-foreground">{f.label}</dt>
                <dd className={cn("text-sm font-semibold tabular-nums", f.warn && "text-status-risk")}>{f.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>

      {r.blockers.length ? (
        <>
          <h3 className="mt-5 mb-2 text-xs font-semibold text-status-blocked">Blockers ({r.blockers.length})</h3>
          <ul className="flex flex-col gap-2">{r.blockers.map((i) => <IssueItem key={i.taskId} issue={i} />)}</ul>
        </>
      ) : null}
      {highRisks.length ? (
        <>
          <h3 className="mt-5 mb-2 text-xs font-semibold text-status-risk">Risks ({highRisks.length})</h3>
          <ul className="flex flex-col gap-2">{highRisks.map((i) => <IssueItem key={i.taskId} issue={i} />)}</ul>
        </>
      ) : null}
      {r.incompleteRequirements.length && r.status !== "BLOCKED" ? (
        <>
          <h3 className="mt-5 mb-2 text-xs font-semibold text-muted-foreground">Still required before {TRANSITION[c.type].milestone.toLowerCase()}</h3>
          <ul className="flex flex-col">
            {r.incompleteRequirements.map((q) => (
              <li key={q.taskId} className="flex items-center justify-between gap-3 border-b py-2 text-sm last:border-0">
                <span className="min-w-0 truncate">{q.taskTitle}</span>
                <span className={cn("shrink-0 text-xs", q.responsible ? "text-muted-foreground" : "font-medium text-status-risk")}>{q.responsible ?? "Unassigned"}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {lowRisks.length ? <p className="mt-4 text-xs text-muted-foreground">{lowRisks.length} optional task{lowRisks.length === 1 ? " is" : "s are"} overdue. This doesn&apos;t affect readiness.</p> : null}
    </Panel>
  );
}

// ── Side panels ──

function PersonLine({ label, person }: { label: string; person: { id: string; fullName: string; jobTitle: string; avatarUrl: string | null } | null }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      {person ? (
        <div className="relative mt-1 flex items-center gap-3">
          <PersonAvatar name={person.fullName} src={person.avatarUrl} />
          <div className="min-w-0">
            <Link href={`/employees/${person.id}`} className="block truncate text-sm font-medium after:absolute after:inset-0 hover:underline">
              {person.fullName}
            </Link>
            <p className="truncate text-xs text-muted-foreground">{person.jobTitle}</p>
          </div>
        </div>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">Not assigned</p>
      )}
    </div>
  );
}

function PeoplePanel({ c }: { c: Case }) {
  const [editing, setEditing] = useState(false);
  const options = useEmployeeOptions();
  const save = useCaseAction((mentorId: string | null) => api(`/transitions/${c.id}`, { method: "PATCH", body: { mentorId } }), "Mentor updated.");
  const onboarding = c.type === "ONBOARDING";
  return (
    <Panel title="People">
      <div className="flex flex-col gap-4">
        <PersonLine label="Manager" person={c.employee.manager} />
        {onboarding ? (
          editing ? (
            <div>
              <label htmlFor="mentor" className="text-xs text-muted-foreground">
                Mentor
              </label>
              <NativeSelect
                id="mentor"
                className="mt-1"
                autoFocus
                defaultValue={c.mentor?.id ?? ""}
                disabled={save.isPending || options.isPending}
                onChange={(e) => save.mutate(e.target.value || null, { onSuccess: () => setEditing(false) })}
                onBlur={() => !save.isPending && setEditing(false)}
              >
                <option value="">No mentor</option>
                {options.data?.people.filter((p) => p.id !== c.employee.id).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.fullName} — {p.jobTitle}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : (
            <div className="flex items-end justify-between gap-2">
              <PersonLine label="Mentor" person={c.mentor} />
              {c.permissions.edit ? (
                <Button variant="ghost" size="sm" className="relative z-10" onClick={() => setEditing(true)}>
                  {c.mentor ? "Change" : "Assign"}
                </Button>
              ) : null}
            </div>
          )
        ) : null}
      </div>
    </Panel>
  );
}

function FirstDayPanel({ c }: { c: Case }) {
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState(c.firstDayPlan);
  const [error, setError] = useState<string>();
  const save = useCaseAction((plan: Case["firstDayPlan"]) => api(`/transitions/${c.id}`, { method: "PATCH", body: { firstDayPlan: plan } }), "First-day plan saved.");

  function submit() {
    const plan = rows.filter((r) => r.time || r.title.trim()).map((r) => ({ time: r.time, title: r.title.trim() }));
    if (plan.some((r) => !r.time || r.title.length < 2)) return setError("Give every entry a time and a title.");
    setError(undefined);
    save.mutate([...plan].sort((a, b) => a.time.localeCompare(b.time)), { onSuccess: () => setEditing(false) });
  }

  return (
    <Panel
      title="First day"
      description="Shown to the employee in their portal"
      action={
        c.permissions.edit && !editing ? (
          <Button variant="ghost" size="sm" onClick={() => { setRows(c.firstDayPlan.length ? c.firstDayPlan : [{ time: "09:30", title: "" }]); setEditing(true); }}>
            {c.firstDayPlan.length ? "Edit" : "Plan"}
          </Button>
        ) : undefined
      }
    >
      {editing ? (
        <div className="flex flex-col gap-2">
          {rows.map((r, i) => (
            <div key={i} className="flex gap-2">
              <Input type="time" aria-label={`Time for entry ${i + 1}`} className="h-10 w-28 shrink-0" value={r.time} onChange={(e) => setRows(rows.map((x, n) => (n === i ? { ...x, time: e.target.value } : x)))} />
              <Input aria-label={`Title for entry ${i + 1}`} className="h-10" placeholder="What happens" maxLength={120} value={r.title} onChange={(e) => setRows(rows.map((x, n) => (n === i ? { ...x, title: e.target.value } : x)))} />
              <Button variant="ghost" size="icon-lg" aria-label={`Remove entry ${i + 1}`} onClick={() => setRows(rows.filter((_, n) => n !== i))}>
                <X aria-hidden />
              </Button>
            </div>
          ))}
          {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
          <div className="mt-1 flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={rows.length >= 12} onClick={() => setRows([...rows, { time: "", title: "" }])}>
              <Plus aria-hidden />
              Add entry
            </Button>
            <span className="flex-1" />
            <Button variant="ghost" size="sm" disabled={save.isPending} onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={save.isPending} onClick={submit}>
              {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Save
            </Button>
          </div>
        </div>
      ) : c.firstDayPlan.length ? (
        <ol className="flex flex-col gap-2">
          {c.firstDayPlan.map((r) => (
            <li key={r.time + r.title} className="flex gap-3 text-sm">
              <span className="w-12 shrink-0 font-medium tabular-nums">{r.time}</span>
              <span className="text-muted-foreground">{r.title}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">No schedule yet. The employee will see that their manager will confirm it.</p>
      )}
    </Panel>
  );
}

function RequirementsPanel({ c }: { c: Case }) {
  if (!c.requirements.length && c.type !== "ONBOARDING") return null;
  const groups = (Object.keys(REQUIREMENT_KIND) as RequirementKind[]).map((kind) => ({ kind, items: c.requirements.filter((r) => r.kind === kind) })).filter((g) => g.items.length);
  return (
    <Panel title="Requirements" description="What this person needs to be ready to work">
      {groups.length ? (
        <div className="flex flex-col gap-3">
          {groups.map((g) => (
            <div key={g.kind}>
              <h3 className="text-xs text-muted-foreground">{REQUIREMENT_KIND[g.kind]}</h3>
              <ul className="mt-1.5 flex flex-wrap gap-1.5">
                {g.items.map((r) => (
                  <li key={r.name} className={cn(chip, "bg-muted")}>
                    {r.name}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <FileText className="mt-0.5 size-4 shrink-0" aria-hidden />
          None recorded for this transition.
        </p>
      )}
    </Panel>
  );
}
