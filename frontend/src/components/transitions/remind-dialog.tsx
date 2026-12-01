"use client";

import { useMutation } from "@tanstack/react-query";
import { Loader2, Send, Sparkles } from "lucide-react";
import { useState } from "react";
import { useAiStatus } from "@/components/ai/assistant";
import { Field } from "@/components/shared/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api";
import { useCaseAction, type CaseTask } from "@/lib/transitions";

/** Send a task's owner a reminder. The assistant can draft the wording; a person always sends it. */
export function RemindDialog({ task, onClose }: { task: CaseTask | null; onClose: () => void }) {
  const ai = useAiStatus();
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string>();
  const [shown, setShown] = useState<CaseTask | null>(null);
  if (task && task !== shown) {
    setShown(task);
    setMessage("");
    setError(undefined);
  }
  const draft = useMutation({
    mutationFn: () => api<{ message: string }>(`/ai/draft-reminder/${shown!.id}`, { method: "POST" }),
    onSuccess: (r) => { setMessage(r.message); setError(undefined); },
    onError: (err) => setError(errorMessage(err)),
  });
  const send = useCaseAction(() => api<{ sentTo: string }>(`/tasks/${shown!.id}/remind`, { method: "POST", body: { message: message.trim() } }), `Reminder sent to ${shown?.assignee?.name}.`);

  return (
    <Dialog open={!!task} onOpenChange={(o) => !o && !send.isPending && onClose()}>
      <DialogContent className="glass sm:max-w-md">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (message.trim().length < 5) return setError("Write a short message.");
            send.mutate(undefined, { onSuccess: onClose });
          }}
        >
          <DialogHeader>
            <DialogTitle>Remind {shown?.assignee?.name}</DialogTitle>
            <DialogDescription>About “{shown?.title}”. They get an in-app notification. One reminder per task per day.</DialogDescription>
          </DialogHeader>
          <Field label="Message" required error={error}>
            <Textarea rows={4} maxLength={600} autoFocus value={message} onChange={(e) => { setMessage(e.target.value); setError(undefined); }} />
          </Field>
          {ai.data?.enabled ? (
            <Button type="button" variant="outline" size="sm" className="w-fit" disabled={draft.isPending} onClick={() => draft.mutate()}>
              {draft.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Sparkles aria-hidden />}
              {message ? "Draft again with AI" : "Draft with AI"}
            </Button>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={send.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={send.isPending}>
              {send.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
              Send reminder
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
