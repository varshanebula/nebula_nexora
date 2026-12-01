"use client";

import { Check, CircleAlert, CircleCheck, Eye, EyeOff, Loader2, Lock, Pencil, ShieldCheck, Undo2 } from "lucide-react";
import { useState } from "react";
import { ReasonDialog } from "@/components/shared/dialogs";
import { Field } from "@/components/shared/field";
import { Panel } from "@/components/shared/panel";
import { ErrorState } from "@/components/shared/states";
import { DocumentList, UploadButton } from "@/components/transitions/documents";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, errorMessage } from "@/lib/api";
import { DETAIL, DETAIL_STATUS, useDetails, type DetailItem, type DetailKind } from "@/lib/details";
import { useCaseAction } from "@/lib/transitions";
import { cn } from "@/lib/utils";

const chip = "inline-flex h-6 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap";

/**
 * Personal details for one employee. The same component serves three readers:
 * the employee (enter and correct), People Operations (check against proof,
 * verify or send back), and anyone else who can see the employee (progress only).
 */
export function DetailsSection({ employeeId, mode }: { employeeId: string; mode: "self" | "staff" }) {
  const { data, error, isPending, refetch } = useDetails(employeeId);
  const [editing, setEditing] = useState<DetailItem | null>(null);
  const self = mode === "self";
  const title = self ? "Your details" : "Personal details";

  if (isPending) return <Skeleton className="h-64 w-full rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const { summary, can } = data;
  if (summary.required === 0 && data.items.length === 0) return null;
  const allVerified = summary.verified === summary.required;

  // People who may only see progress get a compact summary — no values, no files.
  if (!can.see) {
    return (
      <Panel title={title} description="Identity, bank and contact details. Only the employee and People Operations can see the values.">
        <ul className="flex flex-col">
          {data.items.map((i) => (
            <li key={i.kind} className="flex items-center justify-between gap-3 border-b py-2 text-sm last:border-0">
              <span>{i.label}</span>
              <span className={cn(chip, DETAIL_STATUS[i.status].className)}>{i.status === "NOT_SUBMITTED" ? "Not submitted" : DETAIL_STATUS[i.status].label}</span>
            </li>
          ))}
        </ul>
      </Panel>
    );
  }

  return (
    <Panel
      title={title}
      description={
        self
          ? allVerified
            ? "Everything is verified. Thank you."
            : "People Operations needs these before your first day. Only you and People Operations can see them."
          : `${summary.submitted} of ${summary.required} submitted · ${summary.verified} verified${summary.sentBack ? ` · ${summary.sentBack} sent back` : ""}`
      }
      action={
        <span className={cn(chip, allVerified ? "bg-status-ready/12 text-status-ready" : "bg-muted text-muted-foreground")}>
          {allVerified ? <CircleCheck className="mr-1 size-3.5" aria-hidden /> : null}
          {summary.verified}/{summary.required} verified
        </span>
      }
    >
      <ul className="flex flex-col gap-3">
        {data.items.map((item) => (
          <DetailCard key={item.kind} item={item} self={self} canEdit={can.edit} canVerify={can.verify} canReveal={can.reveal} onEdit={() => setEditing(item)} />
        ))}
      </ul>
      <p className="mt-4 flex items-start gap-1.5 text-xs text-muted-foreground">
        <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        Stored encrypted and shown masked. Managers, IT and Security cannot see these values or the files.
      </p>
      <DetailDialog item={editing} employeeId={employeeId} self={self} onClose={() => setEditing(null)} />
    </Panel>
  );
}

function DetailCard({ item, self, canEdit, canVerify, canReveal, onEdit }: { item: DetailItem; self: boolean; canEdit: boolean; canVerify: boolean; canReveal: boolean; onEdit: () => void }) {
  const meta = DETAIL[item.kind];
  const status = DETAIL_STATUS[item.status];
  const [revealed, setRevealed] = useState<{ values: Record<string, unknown>; note: string | null } | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const entered = !!item.masked;
  const verified = item.status === "VERIFIED";

  const verify = useCaseAction(() => api(`/details/${item.id}/verify`, { method: "POST" }), `${item.label} verified.`);
  const reject = useCaseAction((reason: string) => api(`/details/${item.id}/reject`, { method: "POST", body: { reason } }), "Sent back. The employee has been told what to correct.");
  const reveal = useCaseAction(() => api<{ values: Record<string, unknown>; note: string | null }>(`/details/${item.id}/reveal`, { method: "POST" }));

  return (
    <li className={cn("rounded-xl border p-4", item.status === "REJECTED" ? "border-status-blocked/40 bg-status-blocked/5" : "bg-muted/30")}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <meta.icon className="size-4 text-muted-foreground" aria-hidden />
          {item.label}
        </h3>
        <span className={cn(chip, status.className)}>
          {verified ? <ShieldCheck className="mr-1 size-3.5" aria-hidden /> : null}
          {item.awaitingDocument ? "Proof needed" : status.label}
        </span>
      </div>

      {item.status === "REJECTED" && item.rejectionReason ? (
        <p role="alert" className="mt-2 flex items-start gap-1.5 text-sm text-status-blocked">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <span className="font-medium">{self ? "Please correct this: " : "Sent back: "}</span>
            {item.rejectionReason}
          </span>
        </p>
      ) : null}

      {entered ? (
        <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
          {Object.entries(revealed?.values ?? item.masked ?? {}).map(([key, value]) => (
            <div key={key} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{meta.maskedLabels[key] ?? meta.fields.find((f) => f.name === key)?.label ?? (key === "last4" ? "Last four digits" : key)}</dt>
              <dd className={cn("text-sm font-medium break-words", revealed && "text-primary")}>{String(value)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">{self ? meta.intro : "Nothing entered yet."}</p>
      )}
      {revealed?.note ? <p className="mt-2 text-xs text-muted-foreground">{revealed.note}</p> : null}

      {item.needsDocument && entered ? (
        <div className="mt-3 flex flex-col gap-2">
          <p className={cn("text-xs", item.awaitingDocument ? "font-medium text-status-risk" : "text-muted-foreground")}>{item.awaitingDocument ? `One more step: ${meta.proof}` : "Proof"}</p>
          <DocumentList documents={item.documents} />
        </div>
      ) : null}
      {verified && item.verifiedBy ? <p className="mt-2 text-xs text-muted-foreground">Verified by {item.verifiedBy}</p> : null}

      <div className="mt-3 flex flex-wrap gap-2">
        {canEdit && (self || !entered || item.status !== "VERIFIED") ? (
          <Button size="sm" variant={entered ? "outline" : "default"} onClick={onEdit}>
            {entered ? <Pencil aria-hidden /> : null}
            {entered ? (item.status === "REJECTED" ? "Correct" : "Change") : self ? "Add" : "Enter on their behalf"}
          </Button>
        ) : null}
        {canEdit && item.id && item.needsDocument && entered && !verified ? <UploadButton target={{ employeeDetailId: item.id }} label={item.documents.length ? "Add another file" : "Upload proof"} accept="image/png,image/jpeg,.pdf" /> : null}
        {canReveal && item.id && entered ? (
          revealed ? (
            <Button size="sm" variant="ghost" onClick={() => setRevealed(null)}>
              <EyeOff aria-hidden />
              Hide
            </Button>
          ) : (
            <Button size="sm" variant="ghost" disabled={reveal.isPending} onClick={() => reveal.mutate(undefined, { onSuccess: (v) => setRevealed(v as typeof revealed) })} title="Viewing is recorded">
              {reveal.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Eye aria-hidden />}
              Show full values
            </Button>
          )
        ) : null}
        {canVerify && item.status === "SUBMITTED" ? (
          <>
            <Button size="sm" disabled={verify.isPending} onClick={() => verify.mutate()}>
              {verify.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
              Verify
            </Button>
            <Button size="sm" variant="outline" onClick={() => setRejecting(true)}>
              <Undo2 aria-hidden />
              Send back
            </Button>
          </>
        ) : null}
      </div>

      <ReasonDialog open={rejecting} onClose={() => setRejecting(false)} title={`Send ${item.label.toLowerCase()} back?`} description="The employee is notified and can correct and resubmit it." label="What needs correcting" hint="The employee sees this." confirmLabel="Send back" pending={reject.isPending} onConfirm={(reason) => reject.mutate(reason, { onSuccess: () => setRejecting(false) })} />
    </li>
  );
}

function DetailDialog({ item, employeeId, self, onClose }: { item: DetailItem | null; employeeId: string; self: boolean; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<DetailItem | null>(null);
  if (item && item !== shown) {
    setShown(item);
    setValues({});
    setErrors({});
  }
  const kind: DetailKind | undefined = shown?.kind;
  const meta = kind ? DETAIL[kind] : null;
  const save = useCaseAction(() => api<{ status: string }>(`/employees/${employeeId}/details/${kind}`, { method: "PUT", body: values }), (/* saved */) => (shown?.needsDocument && shown.documents.length === 0 ? "Saved. Now upload the proof to finish." : "Saved and sent for verification."));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!meta) return;
    const found: Record<string, string> = {};
    for (const f of meta.fields) {
      const v = values[f.name] ?? "";
      if (f.optional && !v.trim()) continue;
      const problem = f.check?.(v);
      if (problem) found[f.name] = problem;
    }
    setErrors(found);
    if (Object.keys(found).length) return;
    save.mutate(undefined, { onSuccess: onClose, onError: (err) => err instanceof ApiError && err.fields && setErrors(err.fields) });
  }

  return (
    <Dialog open={!!item} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        {shown && meta ? (
          <form onSubmit={submit} className="grid gap-4" noValidate autoComplete="off">
            <DialogHeader>
              <DialogTitle>{shown.label}</DialogTitle>
              <DialogDescription>
                {meta.intro}
                {shown.masked ? " Saved values are never shown in full, so enter them again to change them." : ""}
                {shown.status === "VERIFIED" ? " Changing a verified detail sends it back for verification." : ""}
              </DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {meta.fields.map((f, i) => (
                <Field key={f.name} label={f.label} required={!f.optional} error={errors[f.name]} hint={f.hint} className={cn(f.wide && "sm:col-span-2")}>
                  {f.multiline ? (
                    <Textarea rows={2} maxLength={300} autoFocus={i === 0} value={values[f.name] ?? ""} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
                  ) : (
                    <Input className="h-10" inputMode={f.inputMode} placeholder={f.placeholder} autoFocus={i === 0} autoComplete="off" spellCheck={false} value={values[f.name] ?? ""} onChange={(e) => { setValues({ ...values, [f.name]: e.target.value }); if (errors[f.name]) setErrors({ ...errors, [f.name]: "" }); }} />
                  )}
                </Field>
              ))}
            </div>
            {meta.proof ? <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{shown.documents.length ? "Your uploaded proof stays attached." : `After saving: ${meta.proof}`}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {self ? "Save" : "Save on their behalf"}
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
