"use client";

import { useQuery } from "@tanstack/react-query";
import { Download, FileText, Loader2, Pencil, Trash2, TriangleAlert, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { ConfirmDialog } from "@/components/shared/dialogs";
import { Field } from "@/components/shared/field";
import { Panel } from "@/components/shared/panel";
import { ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import { useCan } from "@/lib/auth";
import { useDownload } from "@/lib/download";
import { formatDate } from "@/lib/format";
import { money, usePayrollAction } from "@/lib/payroll";

/** What leaves payroll: files for the bank and the returns, the organisation's registrations, and each year's tax documents. */

// ── Files for an approved run ──

interface OutputFile { kind: string; label: string; description: string; fileName: string; people: number; total: number; leftOut: { name: string; reason: string }[]; warnings: string[] }
interface Outputs { available: boolean; reason: string | null; month: string; files: OutputFile[] }

/** Shown on an approved or paid run, to people who prepare payroll. */
export function RunOutputs({ runId }: { runId: string }) {
  const allowed = useCan("payroll:prepare");
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "run", runId, "outputs"], queryFn: () => api<Outputs>(`/payroll/runs/${runId}/outputs`), enabled: allowed });
  const { run, busy } = useDownload();
  if (!allowed) return null;
  return (
    <Panel title="Files for the bank and the returns" description="Produced from the approved figures. NEXORA does not send them anywhere: you upload each one yourself. Every download is recorded." className="mb-5" bodyClassName="px-0 pb-0">
      {isPending ? <div className="px-5 pb-5"><Skeleton className="h-40 rounded-xl" /></div> : error ? <ErrorState message={errorMessage(error)} onRetry={() => refetch()} /> : !data.available ? (
        <p className="px-5 pb-5 text-sm text-muted-foreground">{data.reason}</p>
      ) : (
        <ul className="divide-y border-t">
          {data.files.map((f) => {
            const path = `/payroll/runs/${runId}/outputs/${f.kind.toLowerCase()}`;
            return (
              <li key={f.kind} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{f.label}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{f.description}</p>
                  <p className="mt-1.5 text-sm tabular-nums">{f.people ? <>{f.people} {f.people === 1 ? "person" : "people"} · <span className="font-semibold">{money(f.total)}</span></> : <span className="text-muted-foreground">Nobody belongs in this file this month.</span>}</p>
                  {f.leftOut.length ? (
                    <p className="mt-1.5 flex items-start gap-1.5 text-xs text-status-blocked">
                      <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
                      <span><span className="font-medium">Left out: </span>{f.leftOut.map((x) => `${x.name} (${x.reason.charAt(0).toLowerCase()}${x.reason.slice(1)})`).join(", ")}.</span>
                    </p>
                  ) : null}
                  {f.warnings.map((w) => <p key={w} className="mt-1.5 text-xs text-status-risk">{w}</p>)}
                </div>
                <Button variant="outline" className="shrink-0" disabled={!f.people || !!busy} onClick={() => run(path)}>
                  {busy === path ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}Download<span className="sr-only"> {f.label}</span>
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

// ── Registrations ──

interface Employer { legalName: string; address: string; pan: string; tan: string; pfCode: string; esiCode: string; signatoryName: string; signatoryTitle: string; eps: { rate: number; wageCeiling: number }; canEdit: boolean }
interface IdRow { employee: { id: string; name: string; code: string; jobTitle: string }; uan: string; esiNumber: string; hasUan: boolean; hasEsiNumber: boolean; needsUan: boolean; needsEsiNumber: boolean }
const fieldsOf = (err: unknown) => (err instanceof ApiError ? err.fields ?? {} : {});

/** The organisation's numbers with the tax and provident fund bodies, and each person's UAN and ESI number. */
export function Registrations() {
  return (
    <div className="flex flex-col gap-5">
      <EmployerPanel />
      <NumbersPanel />
    </div>
  );
}

function EmployerPanel() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "employer"], queryFn: () => api<Employer>("/payroll/employer") });
  const [draft, setDraft] = useState<Employer | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = usePayrollAction((v: Employer) => api<Employer>("/payroll/employer", { method: "PUT", body: v }), "Saved.");
  if (isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const s = draft ?? data;
  const set = (patch: Partial<Employer>) => { setDraft({ ...s, ...patch }); setErrors({}); };
  const text = (key: "legalName" | "pan" | "tan" | "pfCode" | "esiCode" | "signatoryName" | "signatoryTitle", label: string, hint?: string, max = 120) => (
    <Field label={label} hint={hint} error={errors[key]}><Input className="h-10" maxLength={max} disabled={!data.canEdit} value={s[key]} onChange={(e) => set({ [key]: e.target.value })} /></Field>
  );
  return (
    <Panel title="The organisation's registrations" description={data.canEdit ? "Printed on payslips and tax statements, and needed when the returns are uploaded. Leave blank what you do not have: it is shown as not recorded, never made up." : "Only an administrator can change these."}>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (draft) save.mutate(draft, { onSuccess: () => setDraft(null), onError: (err) => setErrors(Object.keys(fieldsOf(err)).length ? fieldsOf(err) : { form: errorMessage(err) }) }); }}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {text("legalName", "Registered name", "If it differs from the name used here")}
          {text("pan", "PAN", undefined, 10)}
          {text("tan", "TAN", "For income tax deducted from salaries", 10)}
          {text("pfCode", "Provident fund establishment code", undefined, 22)}
          {text("esiCode", "ESI employer code", "17 digits", 17)}
          {text("signatoryName", "Person responsible for tax deduction", undefined, 80)}
          {text("signatoryTitle", "Their designation", undefined, 80)}
          <Field label="Pension share of employer PF, %" error={errors["eps.rate"]}><Input className="h-10" type="number" min={0} max={100} step={0.01} inputMode="decimal" disabled={!data.canEdit} value={s.eps.rate} onChange={(e) => set({ eps: { ...s.eps, rate: Number(e.target.value) } })} /></Field>
          <Field label="Pension wage ceiling, ₹" error={errors["eps.wageCeiling"]}><Input className="h-10" type="number" min={0} step={1} inputMode="decimal" disabled={!data.canEdit} value={s.eps.wageCeiling} onChange={(e) => set({ eps: { ...s.eps, wageCeiling: Number(e.target.value) } })} /></Field>
        </div>
        <Field label="Registered address" error={errors.address}><Textarea rows={2} maxLength={300} disabled={!data.canEdit} value={s.address} onChange={(e) => set({ address: e.target.value })} /></Field>
        {errors.form ? <p role="alert" className="text-sm text-destructive">{errors.form}</p> : null}
        {data.canEdit ? <div><Button type="submit" disabled={!draft || save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save registrations</Button></div> : null}
      </form>
    </Panel>
  );
}

function NumbersPanel() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "statutory-ids"], queryFn: () => api<{ canEdit: boolean; items: IdRow[] }>("/payroll/statutory-ids") });
  const [editing, setEditing] = useState<IdRow | null>(null);
  const [form, setForm] = useState({ uan: "", esiNumber: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = usePayrollAction((v: { id: string; uan: string; esiNumber: string }) => api(`/payroll/statutory-ids/${v.id}`, { method: "PUT", body: { uan: v.uan, esiNumber: v.esiNumber } }), "Saved.");
  if (isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const missing = data.items.filter((i) => (i.needsUan && !i.hasUan) || (i.needsEsiNumber && !i.hasEsiNumber)).length;
  const cell = (value: string, needed: boolean) => (value ? <span className="tabular-nums">{value}</span> : needed ? <span className="text-status-blocked">Needed, not recorded</span> : <span className="text-muted-foreground">Not needed</span>);
  return (
    <>
      <Panel title="Provident fund and ESI numbers" description={missing ? `${missing} ${missing === 1 ? "person is" : "people are"} missing a number the monthly returns need. They are left out of that return until it is recorded.` : "Everyone who needs a number has one recorded."} bodyClassName="px-0 pb-0">
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[40rem] text-sm">
            <thead className="border-y text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 pr-3 pl-5 text-left font-medium">Employee</th>
                <th scope="col" className="px-3 py-2 text-left font-medium">UAN (provident fund)</th>
                <th scope="col" className="px-3 py-2 text-left font-medium">ESI insurance number</th>
                <th scope="col" className="py-2 pr-5 pl-3"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((i) => (
                <tr key={i.employee.id} className="border-b last:border-0">
                  <th scope="row" className="py-2.5 pr-3 pl-5 text-left font-normal"><span className="font-medium">{i.employee.name}</span><span className="block text-xs text-muted-foreground">{i.employee.code} · {i.employee.jobTitle}</span></th>
                  <td className="px-3 py-2.5">{cell(i.uan, i.needsUan)}</td>
                  <td className="px-3 py-2.5">{cell(i.esiNumber, i.needsEsiNumber)}</td>
                  <td className="py-2.5 pr-5 pl-3 text-right">{data.canEdit ? <Button size="sm" variant="ghost" onClick={() => { setEditing(i); setForm({ uan: i.uan, esiNumber: i.esiNumber }); setErrors({}); }}><Pencil aria-hidden />Edit<span className="sr-only"> numbers for {i.employee.name}</span></Button> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <Dialog open={!!editing} onOpenChange={(o) => !o && !save.isPending && setEditing(null)}>
        <DialogContent className="glass sm:max-w-md">
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ id: editing!.employee.id, ...form }, { onSuccess: () => setEditing(null), onError: (err) => setErrors(Object.keys(fieldsOf(err)).length ? fieldsOf(err) : { form: errorMessage(err) }) }); }}>
            <DialogHeader>
              <DialogTitle>Numbers for {editing?.employee.name}</DialogTitle>
              <DialogDescription>Enter them exactly as on the EPFO and ESIC portals. Leave one blank if they do not have it.</DialogDescription>
            </DialogHeader>
            <Field label="UAN" hint="12 digits" error={errors.uan}><Input className="h-10" inputMode="numeric" maxLength={14} value={form.uan} onChange={(e) => { setForm({ ...form, uan: e.target.value }); setErrors({}); }} /></Field>
            <Field label="ESI insurance number" hint="10 digits" error={errors.esiNumber}><Input className="h-10" inputMode="numeric" maxLength={12} value={form.esiNumber} onChange={(e) => { setForm({ ...form, esiNumber: e.target.value }); setErrors({}); }} /></Field>
            {errors.form ? <p role="alert" className="text-sm text-destructive">{errors.form}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={save.isPending} onClick={() => setEditing(null)}>Cancel</Button>
              <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save numbers</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ── Each year's tax documents ──

interface Year { financialYear: string; payslips: number; form16: { name: string; size: number; uploadedAt: string } | null }

/** A person's tax statement and Form 16 for each financial year. `employeeId` is "me" on your own page. */
export function TaxDocuments({ employeeId, bare }: { employeeId: string; bare?: boolean }) {
  const base = `/payroll/tax/employees/${employeeId}`;
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["payroll", "tax", "years", employeeId], queryFn: () => api<{ linked: boolean; canUpload: boolean; items: Year[] }>(`${base}/years`) });
  const { run, busy } = useDownload();
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploadFor, setUploadFor] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const upload = usePayrollAction((v: { fy: string; file: File }) => { const body = new FormData(); body.append("file", v.file); return api(`${base}/form16/${v.fy}`, { method: "POST", body }); }, "Form 16 uploaded. The employee has been told.");
  const remove = usePayrollAction((fy: string) => api(`${base}/form16/${fy}`, { method: "DELETE" }), "Form 16 removed.");
  const mine = employeeId === "me";
  const canUpload = !!data?.canUpload && !mine;
  const body = isPending ? <Skeleton className="h-20 rounded-xl" /> : error ? <ErrorState message={errorMessage(error)} onRetry={() => refetch()} /> : !data.items.length ? (
    <p className="text-sm text-muted-foreground">{mine ? "Documents appear here after your first payslip is approved." : "They have no approved payslips yet."}</p>
  ) : (
    <ul className="flex flex-col divide-y">
      {data.items.map((y) => (
        <li key={y.financialYear} className="flex flex-col gap-2.5 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-medium">Financial year {y.financialYear}</p>
            <p className="text-xs text-muted-foreground">{y.payslips} {y.payslips === 1 ? "payslip" : "payslips"} · {y.form16 ? `Form 16 uploaded on ${formatDate(y.form16.uploadedAt)}` : "Form 16 not uploaded yet"}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {y.payslips ? <Button size="sm" variant="outline" disabled={!!busy} onClick={() => run(`${base}/statement/${y.financialYear}`)}>{busy === `${base}/statement/${y.financialYear}` ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}Tax statement<span className="sr-only"> for {y.financialYear}</span></Button> : null}
            {y.form16 ? <Button size="sm" variant="outline" disabled={!!busy} onClick={() => run(`${base}/form16/${y.financialYear}`)}>{busy === `${base}/form16/${y.financialYear}` ? <Loader2 className="animate-spin" aria-hidden /> : <FileText aria-hidden />}Form 16<span className="sr-only"> for {y.financialYear}</span></Button> : null}
            {canUpload && y.payslips ? <Button size="sm" variant="ghost" disabled={upload.isPending} onClick={() => { setUploadFor(y.financialYear); fileInput.current?.click(); }}>{upload.isPending && uploadFor === y.financialYear ? <Loader2 className="animate-spin" aria-hidden /> : <Upload aria-hidden />}{y.form16 ? "Replace Form 16" : "Upload Form 16"}<span className="sr-only"> for {y.financialYear}</span></Button> : null}
            {canUpload && y.form16 ? <Button size="sm" variant="ghost" onClick={() => setRemoving(y.financialYear)}><Trash2 aria-hidden /><span className="sr-only">Remove Form 16 for {y.financialYear}</span></Button> : null}
          </div>
        </li>
      ))}
    </ul>
  );
  const extras = (
    <>
      <input ref={fileInput} type="file" accept="application/pdf" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file && uploadFor) upload.mutate({ fy: uploadFor, file }); }} />
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} title={`Remove the Form 16 for ${removing}?`} description="The employee will no longer be able to download it. You can upload a corrected one afterwards." confirmLabel="Remove" destructive pending={remove.isPending} onConfirm={() => remove.mutate(removing!, { onSuccess: () => setRemoving(null) })} />
    </>
  );
  const note = "The tax statement is produced from approved payslips. Form 16 is the certificate issued from the tax department's portal; payroll uploads it here after the year ends.";
  if (bare) return <div><h3 className="mb-1 text-sm font-semibold">Tax documents</h3><p className="mb-3 text-xs text-muted-foreground">{note}</p>{body}{extras}</div>;
  return <Panel title="Tax documents" description={note}>{body}{extras}</Panel>;
}
