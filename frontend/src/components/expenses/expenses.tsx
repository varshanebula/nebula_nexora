"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Check, FileText, Inbox, Loader2, Paperclip, Plus, Receipt, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ConfirmDialog, ReasonDialog } from "@/components/shared/dialogs";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { Pill } from "@/components/shared/pill";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { TAB_CLASS } from "@/components/leave/leave";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { money, monthName } from "@/lib/payroll";
import { isoDay, useLinkedTab } from "@/lib/time";
import { EXPENSE_FLAG, expenseState, useWorkAction, type Expense, type ExpensePolicy } from "@/lib/workplace";

interface Mine {
  linked: boolean;
  policy: ExpensePolicy;
  canApprove: boolean;
  canManage: boolean;
  items: Expense[];
  projects: { id: string; name: string; code: string }[];
}
const KEYS = ["expenses", "payroll"];
const fieldsOf = (err: unknown) => (err instanceof ApiError ? (err.fields ?? {}) : {});
const ReceiptLink = ({ e }: { e: Expense }) => (e.hasReceipt ? <a href={`/api/expenses/${e.id}/receipt`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"><Paperclip className="size-3.5" aria-hidden />Receipt</a> : null);
const payment = (e: Expense) => (e.payment ? (e.payment.state === "PAID" ? `Repaid with ${monthName(e.payment.month!)} pay` : e.payment.state === "CANCELLED" ? "Payroll removed this from the run. Ask finance." : `Will be repaid with ${monthName(e.payment.month!)} pay`) : null);

export function Expenses() {
  const linked = useLinkedTab();
  const [chosen, setChosen] = useState<string | null>(null);
  const [editing, setEditing] = useState<Expense | "new" | null>(null);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["expenses", "mine"], queryFn: () => api<Mine>("/expenses/mine") });
  if (isPending) return <><PageHeader title="Expenses" /><Skeleton className="h-64 rounded-2xl" /></>;
  if (error) return <><PageHeader title="Expenses" /><div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div></>;
  const tabs = [{ value: "mine", label: "My claims", show: true }, { value: "approvals", label: "Approvals", show: data.canApprove }, { value: "policy", label: "Policy", show: data.canManage }].filter((t) => t.show);
  const tab = chosen ?? (tabs.some((t) => t.value === linked) ? linked! : "mine");
  return (
    <>
      <PageHeader title="Expenses" description="Claim back what you paid for work. Approved claims are repaid with your salary." actions={data.linked ? <Button onClick={() => setEditing("new")}><Plus aria-hidden />New claim</Button> : null} />
      <Tabs value={tab} onValueChange={(v) => setChosen(String(v))} className="gap-5">
        {tabs.length > 1 ? <div className="overflow-x-auto"><TabsList variant="line" className="h-10 gap-1 border-b">{tabs.map((t) => <TabsTrigger key={t.value} value={t.value} className={TAB_CLASS}>{t.label}</TabsTrigger>)}</TabsList></div> : null}
        <TabsContent value="mine"><MyClaims data={data} onEdit={setEditing} /></TabsContent>
        {data.canApprove ? <TabsContent value="approvals"><Approvals /></TabsContent> : null}
        {data.canManage ? <TabsContent value="policy"><PolicyForm policy={data.policy} /></TabsContent> : null}
      </Tabs>
      <ClaimDialog value={editing} onClose={() => setEditing(null)} policy={data.policy} projects={data.projects} />
    </>
  );
}

function MyClaims({ data, onEdit }: { data: Mine; onEdit: (e: Expense | "new") => void }) {
  const [removing, setRemoving] = useState<Expense | null>(null);
  const submit = useWorkAction(KEYS, (id: string) => api<Expense>(`/expenses/${id}/submit`, { method: "POST" }), "Submitted. Your approver has been notified.");
  const withdraw = useWorkAction(KEYS, (id: string) => api<Expense>(`/expenses/${id}/withdraw`, { method: "POST" }), "Withdrawn. You can change it and submit again.");
  const remove = useWorkAction(KEYS, (id: string) => api(`/expenses/${id}`, { method: "DELETE" }), "Draft deleted.");
  if (!data.linked) return <div className="panel"><EmptyState icon={Receipt} title="This login cannot claim expenses" description="Claims belong to an employee record, and this account is not linked to one." /></div>;
  if (!data.items.length) return <div className="panel"><EmptyState icon={Receipt} title="No claims yet" description="Record an expense, attach the receipt and submit it for approval." action={<Button variant="outline" onClick={() => onEdit("new")}>New claim</Button>} /></div>;
  return (
    <>
      <ul className="panel divide-y">
        {data.items.map((e) => {
          const state = expenseState(e);
          return (
            <li key={e.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{e.title}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{e.category} · {formatDate(e.expenseDate)}{e.project ? ` · ${e.project.name}` : ""}</p>
                {payment(e) ? <p className="mt-1 text-xs text-muted-foreground">{payment(e)}</p> : null}
                {e.decisionNote ? <p className="mt-1 text-xs text-muted-foreground">{e.decidedBy}: “{e.decisionNote}”</p> : null}
                <div className="mt-1"><ReceiptLink e={e} /></div>
              </div>
              <p className="text-base font-semibold tabular-nums">{money(e.amount)}</p>
              <Pill tone={state.tone}>{state.label}</Pill>
              <div className="flex gap-1">
                {e.can.edit ? <Button size="sm" variant="ghost" onClick={() => onEdit(e)}>Edit</Button> : null}
                {e.can.submit ? <Button size="sm" variant="outline" disabled={submit.isPending} onClick={() => submit.mutate(e.id, { onError: (err) => fieldsOf(err).justification && onEdit(e) })}>Submit</Button> : null}
                {e.can.withdraw ? <Button size="sm" variant="ghost" disabled={withdraw.isPending} onClick={() => withdraw.mutate(e.id)}>Withdraw</Button> : null}
                {e.can.remove ? <Button size="icon-sm" variant="ghost" aria-label={`Delete ${e.title}`} onClick={() => setRemoving(e)}><X aria-hidden /></Button> : null}
              </div>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} title={`Delete “${removing?.title}”?`} description="The draft and its receipt are removed." confirmLabel="Delete draft" destructive pending={remove.isPending} onConfirm={() => remove.mutate(removing!.id, { onSuccess: () => setRemoving(null) })} />
    </>
  );
}

function ClaimDialog({ value, onClose, policy, projects }: { value: Expense | "new" | null; onClose: () => void; policy: ExpensePolicy; projects: Mine["projects"] }) {
  const existing = value && value !== "new" ? value : null;
  const blank = { title: "", category: policy.categories[0]?.name ?? "", expenseDate: "", amount: "", description: "", justification: "", projectId: "" };
  const [form, setForm] = useState(blank);
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string>();
  const [shown, setShown] = useState<typeof value>(null);
  if (value !== shown) {
    setShown(value);
    if (value) {
      setForm(existing ? { title: existing.title, category: existing.category, expenseDate: isoDay(existing.expenseDate), amount: String(existing.amount), description: existing.description ?? "", justification: existing.justification ?? "", projectId: existing.project?.id ?? "" } : blank);
      setFile(null); setErrors({}); setProblem(undefined);
    }
  }
  const amount = Number(form.amount);
  const limit = policy.categories.find((c) => c.name === form.category)?.limit ?? null;
  const overLimit = limit !== null && amount > limit;
  const needsReceipt = amount > policy.receiptRequiredAbove && !file && !existing?.hasReceipt;
  // One action: save the details, then the receipt, then submit if asked. Each step must succeed before the next.
  const save = useWorkAction(KEYS, async (submit: boolean) => {
    const saved = await api<Expense>(existing ? `/expenses/${existing.id}` : "/expenses", { method: existing ? "PUT" : "POST", body: { ...form, amount } });
    if (file) { const body = new FormData(); body.append("file", file); await api(`/expenses/${saved.id}/receipt`, { method: "POST", body }); }
    return submit ? api<Expense>(`/expenses/${saved.id}/submit`, { method: "POST" }) : saved;
  }, (e) => (e.status === "SUBMITTED" ? "Submitted. Your approver has been notified." : "Draft saved."));
  const set = (patch: Partial<typeof form>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); setProblem(undefined); };
  const run = (submit: boolean) => {
    if (!form.expenseDate) return setErrors({ expenseDate: "Enter the date on the receipt." });
    if (!(amount > 0)) return setErrors({ amount: "Enter the amount." });
    save.mutate(submit, { onSuccess: onClose, onError: (err) => { setErrors(fieldsOf(err)); if (!Object.keys(fieldsOf(err)).length) setProblem(errorMessage(err)); } });
  };
  return (
    <Dialog open={!!value} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); run(true); }}>
          <DialogHeader>
            <DialogTitle>{existing ? "Edit claim" : "New expense claim"}</DialogTitle>
            <DialogDescription>One claim per receipt. A receipt is needed above {money(policy.receiptRequiredAbove)}.</DialogDescription>
          </DialogHeader>
          <Field label="What was it for" required error={errors.title}><Input className="h-10" maxLength={100} value={form.title} onChange={(e) => set({ title: e.target.value })} /></Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Category" required error={errors.category}>
              <NativeSelect value={form.category} onChange={(e) => set({ category: e.target.value })}>{policy.categories.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}</NativeSelect>
            </Field>
            <Field label="Date on the receipt" required error={errors.expenseDate}><Input type="date" className="h-10" value={form.expenseDate} onChange={(e) => set({ expenseDate: e.target.value })} /></Field>
            <Field label="Amount, ₹" required error={errors.amount} hint={limit !== null ? `Limit ${money(limit)}` : undefined}><Input className="h-10" type="number" min={1} step="0.01" inputMode="decimal" value={form.amount} onChange={(e) => set({ amount: e.target.value })} /></Field>
          </div>
          {overLimit || errors.justification ? (
            <Field label="Why it is over the limit" required error={errors.justification} hint="Your approver sees this."><Textarea rows={2} maxLength={500} value={form.justification} onChange={(e) => set({ justification: e.target.value })} /></Field>
          ) : null}
          {projects.length ? (
            <Field label="Project" hint="Optional. If it was for a client project.">
              <NativeSelect value={form.projectId} onChange={(e) => set({ projectId: e.target.value })}><option value="">None</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</NativeSelect>
            </Field>
          ) : null}
          <Field label="Details" error={errors.description}><Textarea rows={2} maxLength={500} value={form.description} onChange={(e) => set({ description: e.target.value })} /></Field>
          <Field label="Receipt" hint={existing?.hasReceipt && !file ? `Attached: ${existing.receiptName}. Choose a file to replace it.` : "PDF, PNG or JPG."}>
            <Input type="file" className="h-10 pt-2" accept="application/pdf,image/png,image/jpeg" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setProblem(undefined); }} />
          </Field>
          {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={() => run(false)}>Save draft</Button>
            <Button type="submit" disabled={save.isPending || needsReceipt} title={needsReceipt ? "Attach the receipt first" : undefined}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Submit</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Approvals() {
  const [status, setStatus] = useState("SUBMITTED");
  const [prompt, setPrompt] = useState<{ kind: "approve" | "reject"; item: Expense } | null>(null);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["expenses", "approvals", status], queryFn: () => api<{ items: Expense[]; total: number; totalAmount: number }>("/expenses/approvals", { query: { status, pageSize: 50 } }), placeholderData: keepPreviousData });
  const decide = useWorkAction(KEYS, (v: { id: string; decision: "APPROVE" | "REJECT"; note?: string }) => api<Expense>(`/expenses/${v.id}/decide`, { method: "POST", body: { decision: v.decision, note: v.note } }), (e) => (e.status === "APPROVED" ? `Approved. It will be repaid with ${monthName(e.payment!.month!)} pay.` : `Not approved. ${e.employee.name} has been told why.`));
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="w-full sm:w-56">
          <NativeSelect aria-label="Show" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="SUBMITTED">Waiting for a decision</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Not approved</option>
          </NativeSelect>
        </div>
        {data?.total ? <p className="text-sm text-muted-foreground">{data.total} claim{data.total === 1 ? "" : "s"} · {money(data.totalAmount)}</p> : null}
      </div>
      {isPending ? <Skeleton className="h-40 rounded-2xl" /> : error ? <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div> : data.items.length === 0 ? (
        <div className="panel"><EmptyState icon={Inbox} title={status === "SUBMITTED" ? "Nothing is waiting for you" : "Nothing here"} description={status === "SUBMITTED" ? "Expense claims from your team appear here." : undefined} /></div>
      ) : (
        <ul className="flex flex-col gap-3">
          {data.items.map((e) => (
            <li key={e.id} className="panel flex flex-col gap-4 p-5 sm:flex-row sm:items-start">
              <PersonAvatar name={e.employee.name} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{e.employee.name}</p>
                <p className="text-xs text-muted-foreground">{e.employee.jobTitle}{e.employee.department ? ` · ${e.employee.department}` : ""}</p>
                <p className="mt-2.5 text-sm font-medium">{e.title}</p>
                <p className="mt-0.5 text-sm text-muted-foreground">{e.category} · {formatDate(e.expenseDate)}{e.project ? ` · ${e.project.name}` : ""}</p>
                {e.description ? <p className="mt-1.5 text-sm">{e.description}</p> : null}
                {e.flags.map((f) => <p key={f} className="mt-2 flex items-start gap-1.5 text-xs text-status-risk"><TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />{EXPENSE_FLAG[f] ?? f}{f === "OVER_LIMIT" && e.justification ? `: “${e.justification}”` : ""}</p>)}
                {e.decisionNote ? <p className="mt-2 text-xs text-muted-foreground">{e.decidedBy}: “{e.decisionNote}”</p> : null}
                {payment(e) ? <p className="mt-2 text-xs text-muted-foreground">{payment(e)}</p> : null}
                <div className="mt-2">{e.hasReceipt ? <ReceiptLink e={e} /> : <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><FileText className="size-3.5" aria-hidden />No receipt (not required for this amount)</span>}</div>
              </div>
              <p className="text-lg font-semibold tabular-nums">{money(e.amount)}</p>
              {e.can.decide ? (
                <div className="flex shrink-0 gap-2">
                  <Button variant="outline" disabled={decide.isPending} onClick={() => setPrompt({ kind: "reject", item: e })}><X aria-hidden />Decline</Button>
                  <Button disabled={decide.isPending} onClick={() => (e.flags.includes("OVER_LIMIT") ? setPrompt({ kind: "approve", item: e }) : decide.mutate({ id: e.id, decision: "APPROVE" }))}>
                    {decide.isPending && decide.variables?.id === e.id ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}Approve
                  </Button>
                </div>
              ) : <Pill tone={expenseState(e).tone}>{expenseState(e).label}</Pill>}
            </li>
          ))}
        </ul>
      )}
      <ReasonDialog open={prompt?.kind === "reject"} onClose={() => setPrompt(null)} title={`Decline ${prompt?.item.employee.name}'s claim?`} description={prompt ? `${prompt.item.title}, ${money(prompt.item.amount)}. They can correct it and submit again.` : undefined} label="Why" confirmLabel="Decline claim" destructive pending={decide.isPending} onConfirm={(note) => decide.mutate({ id: prompt!.item.id, decision: "REJECT", note }, { onSuccess: () => setPrompt(null) })} />
      <ReasonDialog open={prompt?.kind === "approve"} onClose={() => setPrompt(null)} title="Approve a claim over the limit?" description={prompt ? `${prompt.item.title}, ${money(prompt.item.amount)}. Record why you are approving it.` : undefined} label="Reason for approving" confirmLabel="Approve claim" pending={decide.isPending} onConfirm={(note) => decide.mutate({ id: prompt!.item.id, decision: "APPROVE", note }, { onSuccess: () => setPrompt(null) })} />
    </div>
  );
}

function PolicyForm({ policy }: { policy: ExpensePolicy }) {
  const [draft, setDraft] = useState<{ receiptRequiredAbove: string; categories: { name: string; limit: string }[] } | null>(null);
  const [problem, setProblem] = useState<string>();
  const form = draft ?? { receiptRequiredAbove: String(policy.receiptRequiredAbove), categories: policy.categories.map((c) => ({ name: c.name, limit: c.limit === null ? "" : String(c.limit) })) };
  const save = useWorkAction(KEYS, () => api("/expenses/policy", { method: "PUT", body: { receiptRequiredAbove: Number(form.receiptRequiredAbove), categories: form.categories.map((c) => ({ name: c.name, limit: c.limit === "" ? null : Number(c.limit) })) } }), "Policy saved. It applies to claims submitted from now on.");
  const set = (next: typeof form) => { setDraft(next); setProblem(undefined); };
  return (
    <Panel title="Expense policy" description="Limits are per claim. A claim over its limit needs a reason from the employee and from the approver." className="max-w-2xl">
      <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: () => setDraft(null), onError: (err) => setProblem(Object.values(fieldsOf(err))[0] ?? errorMessage(err)) }); }}>
        <Field label="A receipt is required above, ₹" className="sm:max-w-xs"><Input className="h-10" type="number" min={0} value={form.receiptRequiredAbove} onChange={(e) => set({ ...form, receiptRequiredAbove: e.target.value })} /></Field>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Categories</legend>
          <ul className="flex flex-col gap-2">
            {form.categories.map((c, i) => (
              <li key={i} className="grid grid-cols-[1fr_10rem_auto] gap-2">
                <Input aria-label={`Category ${i + 1} name`} className="h-10" maxLength={40} value={c.name} onChange={(e) => set({ ...form, categories: form.categories.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                <Input aria-label={`${c.name || "Category"} limit in rupees`} className="h-10" type="number" min={1} placeholder="No limit" value={c.limit} onChange={(e) => set({ ...form, categories: form.categories.map((x, j) => (j === i ? { ...x, limit: e.target.value } : x)) })} />
                <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${c.name || "this category"}`} disabled={form.categories.length === 1} onClick={() => set({ ...form, categories: form.categories.filter((_, j) => j !== i) })}><X aria-hidden /></Button>
              </li>
            ))}
          </ul>
          <Button type="button" size="sm" variant="ghost" className="mt-1.5" onClick={() => set({ ...form, categories: [...form.categories, { name: "", limit: "" }] })}><Plus aria-hidden />Add a category</Button>
        </fieldset>
        {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
        <div><Button type="submit" disabled={!draft || save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save policy</Button></div>
      </form>
    </Panel>
  );
}
