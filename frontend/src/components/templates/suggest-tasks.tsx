"use client";

import { useMutation } from "@tanstack/react-query";
import { Check, Loader2, Plus, Sparkles } from "lucide-react";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, errorMessage } from "@/lib/api";
import type { TransitionType } from "@/lib/labels";
import { OWNER_ROLE, type OwnerRole } from "@/lib/transitions";

export interface SuggestedTask {
  title: string;
  description?: string;
  ownerRole: OwnerRole;
  dueOffsetDays: number;
  isCritical: boolean;
}

/** Asks the assistant for tasks this template may be missing. Each one is added only if the author chooses it. */
export function SuggestTasks({ open, onClose, transitionType, existingTitles, onAdd }: { open: boolean; onClose: () => void; transitionType: TransitionType; existingTitles: string[]; onAdd: (task: SuggestedTask) => void }) {
  const [description, setDescription] = useState("");
  const [added, setAdded] = useState<string[]>([]);
  const suggest = useMutation({
    mutationFn: () => api<{ tasks: SuggestedTask[]; note: string }>("/ai/suggest-tasks", { method: "POST", body: { transitionType, description, existingTitles } }),
    onSuccess: () => setAdded([]),
  });
  const timing = (d: number) => (d === 0 ? "on the day" : `${Math.abs(d)} day${Math.abs(d) === 1 ? "" : "s"} ${d < 0 ? "before" : "after"}`);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" aria-hidden />
            Suggest tasks
          </DialogTitle>
          <DialogDescription>The assistant proposes tasks this template may be missing. Nothing is added unless you choose it, and nothing is saved until you save the template.</DialogDescription>
        </DialogHeader>
        <form className="flex items-end gap-2" onSubmit={(e) => {
            e.preventDefault();
            // This dialog is opened from inside the template form. React bubbles events through
            // portals, so without this the template itself would be submitted and saved.
            e.stopPropagation();
            suggest.mutate();
          }}>
          <Field label="Who is this template for?" hint="Optional, e.g. “contractors in Sales” or “remote engineers”." className="flex-1">
            <Input className="h-10" maxLength={400} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <Button type="submit" className="mb-[1.375rem] h-10" disabled={suggest.isPending}>
            {suggest.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {suggest.data ? "Suggest again" : "Suggest"}
          </Button>
        </form>
        {suggest.error ? <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{errorMessage(suggest.error)}</p> : null}
        {suggest.data ? (
          suggest.data.tasks.length ? (
            <ul className="flex flex-col gap-2">
              {suggest.data.tasks.map((t) => {
                const done = added.includes(t.title);
                return (
                  <li key={t.title} className="flex items-start gap-3 rounded-xl border bg-muted/30 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{t.title}</p>
                      {t.description ? <p className="mt-0.5 text-xs text-muted-foreground">{t.description}</p> : null}
                      <p className="mt-1 text-xs text-muted-foreground">
                        {OWNER_ROLE[t.ownerRole]} · {timing(t.dueOffsetDays)}
                        {t.isCritical ? " · critical" : ""}
                      </p>
                    </div>
                    <Button size="sm" variant={done ? "ghost" : "outline"} disabled={done} onClick={() => { onAdd(t); setAdded((a) => [...a, t.title]); }}>
                      {done ? <Check aria-hidden /> : <Plus aria-hidden />}
                      {done ? "Added" : "Add"}
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="rounded-lg bg-muted/50 px-3 py-3 text-sm text-muted-foreground">No further tasks to suggest for this template.</p>
          )
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
