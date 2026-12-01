"use client";

import { useQuery } from "@tanstack/react-query";
import { KeyRound, Loader2, Plus } from "lucide-react";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { Panel } from "@/components/shared/panel";
import { ErrorState } from "@/components/shared/states";
import { AssetsPanel } from "@/components/transitions/impact-panels";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api, ApiError, errorMessage } from "@/lib/api";
import { formatShortDate } from "@/lib/format";
import { useCaseAction, type AccessGrant, type Asset } from "@/lib/transitions";
import { cn } from "@/lib/utils";

interface Data {
  grants: AccessGrant[];
  assets: Asset[];
  canAddGrant: boolean;
  canAddAsset: boolean;
}
const chip = "inline-flex h-6 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap";
const STATUS: Record<AccessGrant["status"], { label: string; className: string }> = {
  ACTIVE: { label: "Active", className: "bg-status-ready/12 text-status-ready" },
  PENDING_GRANT: { label: "Requested", className: "bg-status-risk/12 text-status-risk" },
  REVOKED: { label: "Revoked", className: "bg-muted text-muted-foreground" },
  DENIED: { label: "Denied", className: "bg-muted text-muted-foreground" },
};

/** What this person can get into and what they hold. Records only — NEXORA does not read other systems. */
export function AccessAssetsTab({ employeeId, name }: { employeeId: string; name: string }) {
  const [adding, setAdding] = useState(false);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["employees", "access", employeeId], queryFn: () => api<Data>(`/employees/${employeeId}/access`) });
  if (isPending) return <Skeleton className="h-64 w-full rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const current = data.grants.filter((g) => g.status === "ACTIVE" || g.status === "PENDING_GRANT");
  const past = data.grants.filter((g) => g.status === "REVOKED" || g.status === "DENIED");

  return (
    <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-2">
      <Panel
        title="System access"
        description="Recorded by IT. Changes go through an access review on a transition."
        action={
          data.canAddGrant ? (
            <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              Record
            </Button>
          ) : undefined
        }
      >
        {current.length === 0 ? (
          <p className="text-sm text-muted-foreground">No access is recorded for {name}. That does not mean they have none — only that nothing has been recorded here.</p>
        ) : (
          <ul className="flex flex-col">
            {current.map((g) => (
              <li key={g.id} className="flex items-center gap-2.5 border-b py-2.5 last:border-0">
                <KeyRound className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1 text-sm">
                  <span className="font-medium">{g.system}</span>
                  {g.level ? <span className="text-muted-foreground"> · {g.level}</span> : null}
                  {g.transitionCaseId && g.status === "ACTIVE" ? <span className="block text-xs text-status-risk">Under review{g.decision ? ` · decision: ${g.decision.toLowerCase()}` : ""}</span> : null}
                </span>
                <span className={cn(chip, STATUS[g.status].className)}>{STATUS[g.status].label}</span>
              </li>
            ))}
          </ul>
        )}
        {past.length ? (
          <details className="mt-3">
            <summary className="flex min-h-9 w-fit items-center text-sm text-muted-foreground hover:text-foreground">Past access ({past.length})</summary>
            <ul className="mt-1 flex flex-col">
              {past.map((g) => (
                <li key={g.id} className="flex items-center justify-between gap-3 border-b py-2 text-sm last:border-0">
                  <span className="min-w-0 truncate text-muted-foreground">
                    {g.system}
                    {g.confirmedAt ? ` · ${formatShortDate(g.confirmedAt)}` : ""}
                    {g.confirmedBy ? `, confirmed by ${g.confirmedBy}` : ""}
                  </span>
                  <span className={cn(chip, STATUS[g.status].className)}>{STATUS[g.status].label}</span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </Panel>
      <AssetsPanel assets={{ items: data.assets, canAddAsset: data.canAddAsset }} employeeId={employeeId} title="Assets" description="Company property this person holds." />
      <AddAccessDialog open={adding} onClose={() => setAdding(false)} employeeId={employeeId} />
    </div>
  );
}

function AddAccessDialog({ open, onClose, employeeId }: { open: boolean; onClose: () => void; employeeId: string }) {
  const [system, setSystem] = useState("");
  const [level, setLevel] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setSystem("");
      setLevel("");
      setErrors({});
    }
  }
  const save = useCaseAction(() => api("/access", { method: "POST", body: { employeeId, system, level } }), "Access recorded.");
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass sm:max-w-md">
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (system.trim().length < 2) return setErrors({ system: "Name the system." });
            save.mutate(undefined, { onSuccess: onClose, onError: (err) => err instanceof ApiError && err.fields && setErrors(err.fields) });
          }}
        >
          <DialogHeader>
            <DialogTitle>Record existing access</DialogTitle>
            <DialogDescription>Use this for access the person already has, so it is included in future reviews. It does not grant anything.</DialogDescription>
          </DialogHeader>
          <Field label="System" required error={errors.system}>
            <Input className="h-10" autoFocus placeholder="e.g. GitHub" value={system} onChange={(e) => setSystem(e.target.value)} />
          </Field>
          <Field label="Level" hint="Optional, e.g. admin, read-only.">
            <Input className="h-10" value={level} onChange={(e) => setLevel(e.target.value)} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Record access
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
