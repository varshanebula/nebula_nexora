"use client";

import { Loader2 } from "lucide-react";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError } from "@/lib/api";
import { GATE, OWNER_ROLE, OWNER_ROLES, useAssignable, useCaseAction, type CaseTask, type OwnerRole, type TaskGate } from "@/lib/transitions";

interface Draft {
  title: string;
  description: string;
  ownerRole: OwnerRole;
  assigneeId: string;
  dueDate: string;
  isCritical: boolean;
  requiresEvidence: boolean;
  requiresApproval: boolean;
  gate: TaskGate;
  dependsOn: string[];
}

const toDraft = (t: CaseTask | null, defaultDate: string): Draft => ({
  title: t?.title ?? "",
  description: t?.description ?? "",
  ownerRole: t?.ownerRole ?? "HR",
  assigneeId: t?.assignee?.id ?? "",
  dueDate: (t?.dueDate ?? defaultDate).slice(0, 10),
  isCritical: t?.isCritical ?? false,
  requiresEvidence: t?.requiresEvidence ?? false,
  requiresApproval: t?.requiresApproval ?? false,
  gate: t?.gate?.kind ?? "NONE",
  dependsOn: t?.dependsOn.map((d) => d.id) ?? [],
});

export function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors duration-150 hover:bg-accent/40 has-checked:border-primary/50 has-checked:bg-primary/5">
      <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
    </label>
  );
}

/** Add a task, or edit / reassign an existing one. `state` is null when closed. */
export function TaskDialog({
  state,
  caseId,
  targetDate,
  allTasks,
  onClose,
}: {
  state: { task: CaseTask | null } | null;
  caseId: string;
  targetDate: string;
  allTasks: CaseTask[];
  onClose: () => void;
}) {
  const users = useAssignable(!!state);
  const [draft, setDraft] = useState<Draft>(toDraft(null, targetDate));
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Load the task into the form each time the dialog opens.
  const [shown, setShown] = useState<typeof state>(null);
  if (state && state !== shown) {
    setShown(state);
    setDraft(toDraft(state.task, targetDate));
    setErrors({});
  }
  const editing = shown?.task ?? null;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const save = useCaseAction(
    () => api(editing ? `/tasks/${editing.id}` : `/transitions/${caseId}/tasks`, { method: editing ? "PUT" : "POST", body: { ...draft, assigneeId: draft.assigneeId || null } }),
    editing ? "Task updated." : "Task added.",
  );

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (draft.title.trim().length < 3) found.title = "Give the task a title.";
    if (!draft.dueDate) found.dueDate = "Choose a due date.";
    setErrors(found);
    if (Object.keys(found).length) return;
    save.mutate(undefined, {
      onSuccess: onClose,
      onError: (err) => err instanceof ApiError && err.fields && setErrors(err.fields),
    });
  }

  const others = allTasks.filter((t) => t.id !== editing?.id);
  return (
    <Dialog open={!!state} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit task" : "Add task"}</DialogTitle>
            <DialogDescription>{editing ? "Change the details, owner or dependencies." : "Add a task to this workflow."}</DialogDescription>
          </DialogHeader>
          <Field label="Title" required error={errors.title}>
            <Input className="h-10" autoFocus value={draft.title} onChange={(e) => set("title", e.target.value)} />
          </Field>
          <Field label="Description" error={errors.description}>
            <Textarea rows={2} maxLength={1000} value={draft.description} onChange={(e) => set("description", e.target.value)} />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Function" required>
              <NativeSelect value={draft.ownerRole} onChange={(e) => set("ownerRole", e.target.value as OwnerRole)}>
                {OWNER_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {OWNER_ROLE[r]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Assigned to" error={errors.assigneeId}>
              <NativeSelect value={draft.assigneeId} onChange={(e) => set("assigneeId", e.target.value)} disabled={users.isPending}>
                <option value="">Unassigned</option>
                {users.data?.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Due date" required error={errors.dueDate}>
              <Input className="h-10" type="date" value={draft.dueDate} onChange={(e) => set("dueDate", e.target.value)} />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Toggle label="Critical" hint="Must be done to be ready" checked={draft.isCritical} onChange={(v) => set("isCritical", v)} />
            <Toggle label="Needs evidence" hint="A file must be attached" checked={draft.requiresEvidence} onChange={(v) => set("requiresEvidence", v)} />
            <Toggle label="Needs approval" hint="Someone else signs it off" checked={draft.requiresApproval} onChange={(v) => set("requiresApproval", v)} />
          </div>
          <Field label="Can only be completed when" hint="Ties the task to real records, so it cannot be ticked off early.">
            <NativeSelect value={draft.gate} onChange={(e) => set("gate", e.target.value as TaskGate)}>
              {(Object.keys(GATE) as TaskGate[]).map((g) => (
                <option key={g} value={g}>
                  {GATE[g]}
                </option>
              ))}
            </NativeSelect>
          </Field>
          {others.length ? (
            <fieldset>
              <legend className="text-sm font-medium">Depends on</legend>
              <p className="text-xs text-muted-foreground">This task cannot start until the ticked tasks are complete.</p>
              <div className="mt-2 max-h-40 overflow-y-auto rounded-lg border p-1">
                {others.map((t) => (
                  <label key={t.id} className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-sm hover:bg-accent/50">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={draft.dependsOn.includes(t.id)}
                      onChange={(e) => set("dependsOn", e.target.checked ? [...draft.dependsOn, t.id] : draft.dependsOn.filter((d) => d !== t.id))}
                    />
                    <span className="min-w-0 flex-1 truncate">{t.title}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{OWNER_ROLE[t.ownerRole]}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {editing ? "Save task" : "Add task"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
