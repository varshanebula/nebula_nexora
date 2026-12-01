"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, ShieldCheck, Undo2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Field } from "@/components/shared/field";
import { Panel } from "@/components/shared/panel";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { EmptyState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, errorMessage } from "@/lib/api";
import { formatShortDate, timeAgo } from "@/lib/format";
import { INTERNAL_KIND, TRANSITION } from "@/lib/labels";
import { caseHref } from "@/lib/transitions";
import type { DashboardData } from "./types";

type Approval = DashboardData["approvals"][number];
type Decision = { item: Approval; kind: "approve" | "reject" };

const describe = (a: Approval) => (a.type === "INTERNAL" && a.internalKind ? (INTERNAL_KIND[a.internalKind] ?? "Internal move") : TRANSITION[a.type].label);

export function PendingApprovals({ approvals }: { approvals: Approval[] }) {
  const [decision, setDecision] = useState<Decision | null>(null);

  return (
    <Panel title="Pending approvals" description={approvals.length ? "Transitions waiting for your decision" : undefined}>
      {approvals.length === 0 ? (
        <EmptyState compact icon={ShieldCheck} title="Nothing to approve" description="Transitions submitted for approval will appear here." />
      ) : (
        <ul className="-mx-2 flex flex-col">
          {approvals.map((a) => (
            <li key={a.caseId} className="flex flex-col gap-3 rounded-lg px-2 py-3 not-last:border-b">
              <div className="flex items-center gap-3">
                <PersonAvatar name={a.employee.fullName} src={a.employee.avatarUrl} />
                <div className="min-w-0 flex-1">
                  <Link href={caseHref(a.type, a.caseId)} className="block truncate text-sm font-medium hover:underline">
                    {a.employee.fullName}
                  </Link>
                  <p className="text-xs text-muted-foreground">
                    {describe(a)} · {TRANSITION[a.type].milestone.toLowerCase()} {formatShortDate(a.targetDate)} · requested {timeAgo(a.requestedAt)}
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                <Button size="sm" className="flex-1" onClick={() => setDecision({ item: a, kind: "approve" })}>
                  <Check aria-hidden />
                  Approve
                </Button>
                <Button size="sm" variant="outline" className="flex-1" onClick={() => setDecision({ item: a, kind: "reject" })}>
                  <Undo2 aria-hidden />
                  Send back
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <DecisionDialog decision={decision} onClose={() => setDecision(null)} />
    </Panel>
  );
}

function DecisionDialog({ decision, onClose }: { decision: Decision | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string>();
  // Keep the last decision rendered while the dialog animates out.
  const [shown, setShown] = useState<Decision | null>(null);
  if (decision && decision !== shown) {
    setShown(decision);
    setReason("");
    setReasonError(undefined);
  }

  const mutation = useMutation({
    mutationFn: (d: Decision) =>
      api(`/transitions/${d.item.caseId}/${d.kind}`, { method: "POST", body: d.kind === "reject" ? { reason: reason.trim() } : undefined }),
    onSuccess: (_data, d) => {
      toast.success(
        d.kind === "approve"
          ? `Approved. ${d.item.employee.fullName}'s workflow is now active.`
          : `Sent back to draft. The requester has been notified.`,
      );
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      void qc.invalidateQueries({ queryKey: ["cases"] });
      void qc.invalidateQueries({ queryKey: ["notifications"] });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.fields?.reason) setReasonError(err.fields.reason);
      else toast.error(errorMessage(err));
    },
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!shown) return;
    if (shown.kind === "reject" && reason.trim().length < 3) {
      setReasonError("Give a short reason so the requester knows what to change.");
      return;
    }
    mutation.mutate(shown);
  }

  const approve = shown?.kind === "approve";
  return (
    <Dialog open={!!decision} onOpenChange={(open) => !open && !mutation.isPending && onClose()}>
      <DialogContent className="glass sm:max-w-md">
        {shown ? (
          <form onSubmit={submit} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>{approve ? "Approve this transition?" : "Send back for changes?"}</DialogTitle>
              <DialogDescription>
                {approve
                  ? `${describe(shown.item)} for ${shown.item.employee.fullName}. The workflow becomes active and task owners are notified.`
                  : `${describe(shown.item)} for ${shown.item.employee.fullName} returns to draft. Nothing is deleted.`}
              </DialogDescription>
            </DialogHeader>
            {approve ? null : (
              <Field label="Reason" required error={reasonError} hint="Shared with the person who requested it.">
                <Textarea
                  rows={3}
                  maxLength={500}
                  autoFocus
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    setReasonError(undefined);
                  }}
                />
              </Field>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={mutation.isPending} onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant={approve ? "default" : "destructive"} disabled={mutation.isPending}>
                {mutation.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {approve ? "Approve" : "Send back"}
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
