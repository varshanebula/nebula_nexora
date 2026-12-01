"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  Ban,
  BellRing,
  Check,
  ChevronDown,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  ListChecks,
  Loader2,
  Lock,
  OctagonX,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  SkipForward,
  Timer,
  Trash2,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { ConfirmDialog, ReasonDialog } from "@/components/shared/dialogs";
import { Panel } from "@/components/shared/panel";
import { EmptyState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { daysUntil, formatShortDate, relativeDay } from "@/lib/format";
import { DURATION, EASE } from "@/lib/motion";
import { OWNER_ROLE, OWNER_ROLES, useCaseAction, type CaseDetail, type CaseTask, type TaskStatus } from "@/lib/transitions";
import { cn } from "@/lib/utils";
import { DocumentList, UploadButton } from "./documents";
import { RemindDialog } from "./remind-dialog";
import { TaskDialog } from "./task-dialog";

export const TASK_STATUS: Record<TaskStatus, { label: string; icon: LucideIcon; className: string }> = {
  PENDING: { label: "Not started", icon: CircleDashed, className: "text-muted-foreground" },
  IN_PROGRESS: { label: "In progress", icon: Timer, className: "text-status-progress" },
  BLOCKED: { label: "Blocked", icon: OctagonX, className: "text-status-blocked" },
  COMPLETED: { label: "Done", icon: CircleCheck, className: "text-status-ready" },
  SKIPPED: { label: "Skipped", icon: CircleSlash, className: "text-muted-foreground" },
};

const chip = "inline-flex h-5 items-center rounded-full px-1.5 text-[0.6875rem] font-medium whitespace-nowrap";
type Action = "start" | "complete" | "unblock" | "reopen";
type Prompt = { kind: "block" | "skip" | "reject" | "remove" | "remind"; task: CaseTask } | null;

/** Hook with every task mutation, so the staff view and the employee portal behave identically. */
export function useTaskActions() {
  const status = useCaseAction(
    (v: { task: CaseTask; action: Action | "block" | "skip"; reason?: string }) => api<{ awaitingApproval?: boolean }>(`/tasks/${v.task.id}/status`, { method: "POST", body: { action: v.action, reason: v.reason } }),
    (v) =>
      ({
        start: "Task started.",
        complete: v.task.requiresApproval ? "Submitted. It counts once someone approves it." : "Task completed.",
        unblock: "Task unblocked.",
        reopen: "Task reopened.",
        block: "Marked as blocked. The people managing this transition have been told.",
        skip: "Task skipped.",
      })[v.action],
  );
  const approval = useCaseAction(
    (v: { task: CaseTask; decision: "approve" | "reject"; note?: string }) => api(`/tasks/${v.task.id}/approval`, { method: "POST", body: { decision: v.decision, note: v.note } }),
    (v) => (v.decision === "approve" ? "Approved. The task is complete." : "Sent back to the owner."),
  );
  const remove = useCaseAction((task: CaseTask) => api(`/tasks/${task.id}`, { method: "DELETE" }), "Task removed.");
  return { status, approval, remove };
}

export function TaskRow({
  task,
  actions,
  onEdit,
  onPrompt,
  showOwner = true,
  removable,
}: {
  task: CaseTask;
  actions: ReturnType<typeof useTaskActions>;
  onEdit?: () => void;
  onPrompt: (p: Prompt) => void;
  showOwner?: boolean;
  removable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const meta = TASK_STATUS[task.status];
  const closed = task.status === "COMPLETED" || task.status === "SKIPPED";
  const waiting = !closed && task.waitingOn.length > 0;
  const awaitingApproval = task.approvalStatus === "PENDING";
  const overdue = !closed && daysUntil(task.dueDate) < 0;
  const busy = actions.status.isPending && actions.status.variables?.task.id === task.id;
  const run = (action: Action) => actions.status.mutate({ task, action });
  const missingEvidence = task.requiresEvidence && task.documents.length === 0;
  const gateOpen = !closed && task.gate !== null && !task.gate.ok;
  const Icon = waiting && task.status === "PENDING" ? Lock : meta.icon;

  return (
    <li className="border-b last:border-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex min-h-14 w-full items-center gap-3 px-1 py-2.5 text-left">
        <Icon className={cn("size-[1.125rem] shrink-0", meta.className)} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium", closed && "text-muted-foreground")}>
            <span className={cn(task.status === "SKIPPED" && "line-through")}>{task.title}</span>
            {task.isCritical ? <span className={cn(chip, "bg-status-blocked/12 text-status-blocked")}>Critical</span> : null}
            {awaitingApproval ? <span className={cn(chip, "bg-status-risk/12 text-status-risk")}>Awaiting approval</span> : null}
            {task.approvalStatus === "REJECTED" ? <span className={cn(chip, "bg-status-blocked/12 text-status-blocked")}>Sent back</span> : null}
          </span>
          <span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
            <span className={meta.className}>{waiting && task.status === "PENDING" ? "Waiting on another task" : meta.label}</span>
            <span aria-hidden>·</span>
            <span className={cn(overdue && "font-medium text-status-risk")}>{closed ? `Due ${formatShortDate(task.dueDate)}` : `Due ${relativeDay(task.dueDate)}`}</span>
            {showOwner ? (
              <>
                <span aria-hidden>·</span>
                <span className={cn(!task.assignee && "font-medium text-status-risk")}>{task.assignee?.name ?? "Unassigned"}</span>
              </>
            ) : null}
          </span>
        </span>
        <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-200", open && "rotate-180")} aria-hidden />
      </button>

      <AnimatePresence initial={false}>
        {open ? (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: DURATION.ui, ease: EASE }} className="overflow-hidden">
            <div className="flex flex-col gap-3 pr-1 pb-4 pl-[1.875rem]">
              {task.description ? <p className="text-sm text-muted-foreground">{task.description}</p> : null}
              {task.status === "BLOCKED" && task.blockedReason ? (
                <p className="rounded-lg bg-status-blocked/10 px-3 py-2 text-sm text-status-blocked">
                  <span className="font-semibold">Blocked: </span>
                  {task.blockedReason}
                </p>
              ) : null}
              {task.dependsOn.length ? (
                <div className="text-sm">
                  <p className="text-xs text-muted-foreground">Depends on</p>
                  <ul className="mt-1 flex flex-col gap-1">
                    {task.dependsOn.map((d) => {
                      const D = TASK_STATUS[d.status];
                      return (
                        <li key={d.id} className="flex items-center gap-2">
                          <D.icon className={cn("size-3.5 shrink-0", D.className)} aria-hidden />
                          <span>{d.title}</span>
                          <span className="text-xs text-muted-foreground">({D.label.toLowerCase()})</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
              {task.requiresEvidence || task.documents.length ? (
                <div className="flex flex-col gap-2">
                  <p className="text-xs text-muted-foreground">
                    {task.requiresEvidence ? (missingEvidence ? "Evidence required — attach a file before completing." : "Evidence") : "Attachments"}
                  </p>
                  <DocumentList documents={task.documents} />
                </div>
              ) : null}
              {task.gate && !closed ? (
                <p className={cn("flex items-start gap-1.5 rounded-lg px-3 py-2 text-sm", task.gate.ok ? "bg-status-ready/10 text-status-ready" : "bg-muted text-muted-foreground")}>
                  {task.gate.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden /> : <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />}
                  <span>
                    <span className="font-medium">{task.gate.label}.</span> {task.gate.ok ? "Condition met." : task.gate.message}
                  </span>
                </p>
              ) : null}
              {closed && task.completedBy ? <p className="text-xs text-muted-foreground">Completed by {task.completedBy}{task.completedAt ? ` on ${formatShortDate(task.completedAt)}` : ""}</p> : null}

              <div className="flex flex-wrap gap-2">
                {task.canAct && !awaitingApproval ? (
                  <>
                    {task.status === "PENDING" ? (
                      <Button size="sm" variant="outline" disabled={busy || waiting} onClick={() => run("start")}>
                        <Play aria-hidden />
                        Start
                      </Button>
                    ) : null}
                    {task.status === "PENDING" || task.status === "IN_PROGRESS" ? (
                      <>
                        <Button size="sm" disabled={busy || waiting || missingEvidence || gateOpen} onClick={() => run("complete")}>
                          {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
                          {task.requiresApproval ? "Submit for approval" : "Mark complete"}
                        </Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => onPrompt({ kind: "block", task })}>
                          <Ban aria-hidden />
                          Blocked…
                        </Button>
                      </>
                    ) : null}
                    {task.status === "BLOCKED" ? (
                      <Button size="sm" disabled={busy} onClick={() => run("unblock")}>
                        <Undo2 aria-hidden />
                        Unblock
                      </Button>
                    ) : null}
                    {!closed ? <UploadButton target={{ taskId: task.id }} label={task.requiresEvidence ? "Attach evidence" : "Attach file"} /> : null}
                  </>
                ) : null}
                {task.canApprove ? (
                  <>
                    <Button size="sm" disabled={actions.approval.isPending} onClick={() => actions.approval.mutate({ task, decision: "approve" })}>
                      <Check aria-hidden />
                      Approve
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => onPrompt({ kind: "reject", task })}>
                      <Undo2 aria-hidden />
                      Send back
                    </Button>
                  </>
                ) : null}
                {task.canEdit && onEdit ? (
                  <>
                    {closed && task.canAct ? (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => run("reopen")}>
                        <RotateCcw aria-hidden />
                        Reopen
                      </Button>
                    ) : null}
                    {!closed && task.canAct && task.assignee ? (
                      <Button size="sm" variant="ghost" onClick={() => onPrompt({ kind: "remind", task })}>
                        <BellRing aria-hidden />
                        Remind
                      </Button>
                    ) : null}
                    {task.status !== "COMPLETED" ? (
                      <Button size="sm" variant="ghost" onClick={onEdit}>
                        <Pencil aria-hidden />
                        Edit or reassign
                      </Button>
                    ) : null}
                    {task.canAct && !closed && !task.isCritical ? (
                      <Button size="sm" variant="ghost" onClick={() => onPrompt({ kind: "skip", task })}>
                        <SkipForward aria-hidden />
                        Skip
                      </Button>
                    ) : null}
                    {removable ? (
                      <Button size="sm" variant="ghost" className="text-destructive" onClick={() => onPrompt({ kind: "remove", task })}>
                        <Trash2 aria-hidden />
                        Remove
                      </Button>
                    ) : null}
                  </>
                ) : null}
              </div>
              {waiting && task.canAct ? (
                <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                  <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                  Can start once {task.waitingOn.map((t) => `“${t}”`).join(" and ")} {task.waitingOn.length === 1 ? "is" : "are"} complete.
                </p>
              ) : null}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  );
}

/** Reason and confirmation dialogs shared by every task list. */
export function TaskPrompts({ prompt, onClose, actions }: { prompt: Prompt; onClose: () => void; actions: ReturnType<typeof useTaskActions> }) {
  const done = { onSuccess: onClose };
  const title = prompt?.task.title ?? "";
  return (
    <>
      <ReasonDialog
        open={prompt?.kind === "block"}
        onClose={onClose}
        title="What is blocking this task?"
        description={`“${title}” will be marked as blocked${prompt?.task.isCritical ? " and, because it is critical, so will the whole transition" : ""}.`}
        label="What's in the way"
        hint="Be specific — this is shown to everyone following the transition."
        confirmLabel="Mark as blocked"
        destructive
        pending={actions.status.isPending}
        onConfirm={(reason) => prompt && actions.status.mutate({ task: prompt.task, action: "block", reason }, done)}
      />
      <ReasonDialog
        open={prompt?.kind === "skip"}
        onClose={onClose}
        title="Skip this task?"
        description={`“${title}” will be closed without being done. It stays in the record as skipped.`}
        label="Why it isn't needed"
        confirmLabel="Skip task"
        pending={actions.status.isPending}
        onConfirm={(reason) => prompt && actions.status.mutate({ task: prompt.task, action: "skip", reason }, done)}
      />
      <ReasonDialog
        open={prompt?.kind === "reject"}
        onClose={onClose}
        title="Send this task back?"
        description={`“${title}” returns to its owner to be redone.`}
        label="What needs to change"
        confirmLabel="Send back"
        pending={actions.approval.isPending}
        onConfirm={(note) => prompt && actions.approval.mutate({ task: prompt.task, decision: "reject", note }, done)}
      />
      <RemindDialog task={prompt?.kind === "remind" ? prompt.task : null} onClose={onClose} />
      <ConfirmDialog
        open={prompt?.kind === "remove"}
        onClose={onClose}
        title="Remove this task?"
        description={`“${title}” will be removed from this workflow. Tasks that depend on it will no longer wait for it.`}
        confirmLabel="Remove task"
        destructive
        pending={actions.remove.isPending}
        onConfirm={() => prompt && actions.remove.mutate(prompt.task, done)}
      />
    </>
  );
}

type Filter = "all" | "open" | "mine";

/** The workflow, grouped by the function that owns each task. */
export function TaskPanel({ c }: { c: CaseDetail }) {
  const me = useMe().data?.user;
  const actions = useTaskActions();
  const [filter, setFilter] = useState<Filter>("all");
  const [prompt, setPrompt] = useState<Prompt>(null);
  const [dialog, setDialog] = useState<{ task: CaseTask | null } | null>(null);
  const draft = c.status === "DRAFT" || c.status === "PENDING_APPROVAL";

  const mineCount = c.tasks.filter((t) => t.assignee?.id === me?.id && t.status !== "COMPLETED" && t.status !== "SKIPPED").length;
  const visible = c.tasks.filter((t) => (filter === "open" ? t.status !== "COMPLETED" && t.status !== "SKIPPED" : filter === "mine" ? t.assignee?.id === me?.id : true));
  const groups = OWNER_ROLES.map((role) => ({ role, tasks: visible.filter((t) => t.ownerRole === role), all: c.tasks.filter((t) => t.ownerRole === role && t.status !== "SKIPPED") })).filter((g) => g.tasks.length);

  const filterButton = (value: Filter, label: string) => (
    <button
      type="button"
      aria-pressed={filter === value}
      onClick={() => setFilter(value)}
      className={cn("h-8 rounded-lg px-2.5 text-xs font-medium transition-colors duration-150 pointer-coarse:h-11", filter === value ? "bg-accent text-foreground ring-1 ring-border" : "text-muted-foreground hover:text-foreground")}
    >
      {label}
    </button>
  );

  return (
    <Panel
      title="Workflow"
      description={draft ? "Review the tasks. Edit, add, remove or reassign before activating." : `${c.tasks.filter((t) => t.status === "COMPLETED").length} of ${c.tasks.filter((t) => t.status !== "SKIPPED").length} tasks complete`}
      action={
        c.permissions.edit ? (
          <Button size="sm" variant="outline" onClick={() => setDialog({ task: null })}>
            <Plus aria-hidden />
            Add task
          </Button>
        ) : undefined
      }
    >
      <div role="group" aria-label="Filter tasks" className="mb-2 flex gap-1">
        {filterButton("all", `All (${c.tasks.length})`)}
        {filterButton("open", "Open")}
        {filterButton("mine", `Mine${mineCount ? ` (${mineCount})` : ""}`)}
      </div>
      {groups.length === 0 ? (
        <EmptyState compact icon={ListChecks} title={c.tasks.length ? "No tasks match this filter" : "No tasks yet"} description={c.tasks.length ? undefined : "Add the first task to build this workflow."} />
      ) : (
        groups.map((g) => (
          <section key={g.role} className="mt-4 first:mt-2">
            <h3 className="flex items-center justify-between border-b pb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {OWNER_ROLE[g.role]}
              <span className="font-medium tracking-normal normal-case tabular-nums">
                {g.all.filter((t) => t.status === "COMPLETED").length}/{g.all.length}
              </span>
            </h3>
            <ul>
              {g.tasks.map((t) => (
                <TaskRow key={t.id} task={t} actions={actions} onPrompt={setPrompt} onEdit={() => setDialog({ task: t })} removable={draft && c.permissions.edit} />
              ))}
            </ul>
          </section>
        ))
      )}
      <TaskPrompts prompt={prompt} onClose={() => setPrompt(null)} actions={actions} />
      <TaskDialog state={dialog} caseId={c.id} targetDate={c.targetDate} allTasks={c.tasks} onClose={() => setDialog(null)} />
    </Panel>
  );
}
