"use client";

import { useQuery } from "@tanstack/react-query";
import { Check, Copy, KeyRound, Loader2, Plus, ShieldOff, Trash2, X } from "lucide-react";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { ConfirmDialog } from "@/components/shared/dialogs";
import { Panel } from "@/components/shared/panel";
import { Pill } from "@/components/shared/pill";
import { ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import { ROLE_LABEL, type SystemRole } from "@/lib/auth";
import { formatDate, timeAgo } from "@/lib/format";
import { useWorkAction } from "@/lib/workplace";
import { cn } from "@/lib/utils";

const KEYS = ["settings", "me", "account"];
const ROLES = Object.keys(ROLE_LABEL) as SystemRole[];
const fieldsOf = (err: unknown) => (err instanceof ApiError ? (err.fields ?? {}) : {});
const firstProblem = (err: unknown) => Object.values(fieldsOf(err))[0] ?? errorMessage(err);

// ── Organisation ──

interface Portal { intro: string; welcomeGuide: string[]; policies: { title: string; summary: string }[]; faqs: { question: string; answer: string }[] }
interface Org { name: string; emailNotifications: boolean; emailAvailable: boolean; security: { requireTwoFactorFor: SystemRole[]; requireConsentForDetails: boolean }; portal: Portal }

export function Organisation() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["settings", "organisation"], queryFn: () => api<Org>("/settings/organisation") });
  if (isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  return (
    <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-2">
      <General org={data} />
      <SecurityPolicy org={data} />
      <Modules />
      <PortalEditor portal={data.portal} />
    </div>
  );
}

interface ModuleData { modules: Record<string, boolean>; catalogue: { key: string; label: string; requires: string | null }[] }

/** Which optional modules this organisation uses. Off hides it for everyone and closes its API; nothing is deleted. */
function Modules() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["settings", "modules"], queryFn: () => api<ModuleData>("/settings/modules") });
  const [draft, setDraft] = useState<Record<string, boolean> | null>(null);
  const [problem, setProblem] = useState<string>();
  const form = draft ?? data?.modules;
  const save = useWorkAction(KEYS, () => api("/settings/modules", { method: "PUT", body: form }), "Saved. The menu changes for everyone the next time they load a page.");
  if (isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (error || !form) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const label = (key: string) => data.catalogue.find((m) => m.key === key)?.label ?? key;
  const toggle = (key: string, on: boolean) => {
    const next = { ...form, [key]: on };
    // Keep pairs consistent: switching off takes dependants with it, switching on brings what it needs.
    for (const m of data.catalogue) {
      if (!on && m.requires === key) next[m.key] = false;
      if (on && m.key === key && m.requires) next[m.requires] = true;
    }
    setDraft(next);
    setProblem(undefined);
  };
  return (
    <Panel title="Modules" description="Switch on only what your organisation uses. People, onboarding, moves, offboarding, responsibilities and knowledge are always on.">
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: () => setDraft(null), onError: (err) => setProblem(firstProblem(err)) }); }}>
        <ul className="grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2">
          {data.catalogue.map((m) => (
            <li key={m.key}>
              <label className="flex items-start gap-2.5 text-sm">
                <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={form[m.key] !== false} onChange={(e) => toggle(m.key, e.target.checked)} />
                <span><span className="font-medium">{m.label}</span>{m.requires ? <span className="block text-xs text-muted-foreground">Needs {label(m.requires)}</span> : null}</span>
              </label>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">Switching a module off hides it from everyone&apos;s menu and closes it on the server. Nothing is deleted: switch it back on and everything is as it was.</p>
        {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
        <div><Button type="submit" disabled={!draft || save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save modules</Button></div>
      </form>
    </Panel>
  );
}

function General({ org }: { org: Org }) {
  const [name, setName] = useState(org.name);
  const [error, setError] = useState<string>();
  const rename = useWorkAction(KEYS, () => api("/settings/organisation", { method: "PUT", body: { name } }), "Name saved.");
  const email = useWorkAction(KEYS, (enabled: boolean) => api("/settings/notifications", { method: "PUT", body: { enabled } }), "Saved.");
  return (
    <Panel title="Organisation">
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); rename.mutate(undefined, { onError: (err) => setError(firstProblem(err)) }); }}>
        <Field label="Name" required error={error} hint="Shown on payslips, settlements and the sign-in page."><Input className="h-10" maxLength={120} value={name} onChange={(e) => { setName(e.target.value); setError(undefined); }} /></Field>
        <div><Button type="submit" variant="outline" disabled={rename.isPending || name.trim() === org.name}>{rename.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save name</Button></div>
      </form>
      <div className="mt-6 border-t pt-4">
        <label className="flex items-start gap-2.5 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={org.emailNotifications} disabled={email.isPending} onChange={(e) => email.mutate(e.target.checked)} />
          <span><span className="font-medium">Send email copies of important notifications</span><span className="block text-xs text-muted-foreground">Approvals, blockers and new tasks. Everything is always available in the app.{org.emailAvailable ? "" : " No email service is connected to this installation, so nothing is sent yet."}</span></span>
        </label>
      </div>
    </Panel>
  );
}

function SecurityPolicy({ org }: { org: Org }) {
  const [draft, setDraft] = useState<Org["security"] | null>(null);
  const [problem, setProblem] = useState<string>();
  const form = draft ?? org.security;
  const save = useWorkAction(KEYS, () => api("/settings/security", { method: "PUT", body: form }), "Security policy saved. It applies from each person's next request.");
  const set = (patch: Partial<Org["security"]>) => { setDraft({ ...form, ...patch }); setProblem(undefined); };
  return (
    <Panel title="Security and consent">
      <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: () => setDraft(null), onError: (err) => setProblem(firstProblem(err)) }); }}>
        <fieldset>
          <legend className="text-sm font-medium">Require two-step sign-in for</legend>
          <p className="mb-2 text-xs text-muted-foreground">People in these roles can only reach their account settings until they turn it on.</p>
          <div className="grid grid-cols-2 gap-2">
            {ROLES.map((r) => (
              <label key={r} className="flex items-center gap-2.5 text-sm">
                <input type="checkbox" className="size-4 accent-primary" checked={form.requireTwoFactorFor.includes(r)} onChange={(e) => set({ requireTwoFactorFor: e.target.checked ? [...form.requireTwoFactorFor, r] : form.requireTwoFactorFor.filter((x) => x !== r) })} />
                {ROLE_LABEL[r]}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex items-start gap-2.5 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={form.requireConsentForDetails} onChange={(e) => set({ requireConsentForDetails: e.target.checked })} />
          <span><span className="font-medium">Require the privacy notice to be accepted before personal details are submitted</span><span className="block text-xs text-muted-foreground">Applies to people entering their own identity, bank, address and phone details. Publish a privacy notice under Policies first.</span></span>
        </label>
        {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
        <div><Button type="submit" disabled={!draft || save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save policy</Button></div>
      </form>
    </Panel>
  );
}

function PortalEditor({ portal }: { portal: Portal }) {
  const [draft, setDraft] = useState<Portal | null>(null);
  const [problem, setProblem] = useState<string>();
  const form = draft ?? portal;
  const save = useWorkAction(KEYS, () => api("/settings/portal", { method: "PUT", body: form }), "Portal content saved. Joiners see it straight away.");
  const set = (patch: Partial<Portal>) => { setDraft({ ...form, ...patch }); setProblem(undefined); };
  const remove = (label: string, onClick: () => void) => <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${label}`} onClick={onClick}><X aria-hidden /></Button>;
  return (
    <Panel title="Joiner portal" description="What new joiners read in their workspace before day one" className="lg:col-span-2">
      <form className="grid gap-6" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: () => setDraft(null), onError: (err) => setProblem(Object.keys(fieldsOf(err)).length ? "Fill in every line, or remove the empty ones." : errorMessage(err)) }); }}>
        <Field label="About the company"><Textarea rows={3} maxLength={1000} value={form.intro} onChange={(e) => set({ intro: e.target.value })} /></Field>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Welcome guide</legend>
          <ul className="flex flex-col gap-2">{form.welcomeGuide.map((g, i) => <li key={i} className="grid grid-cols-[1fr_auto] gap-2"><Input aria-label={`Welcome guide point ${i + 1}`} className="h-10" maxLength={300} value={g} onChange={(e) => set({ welcomeGuide: form.welcomeGuide.map((x, j) => (j === i ? e.target.value : x)) })} />{remove(`point ${i + 1}`, () => set({ welcomeGuide: form.welcomeGuide.filter((_, j) => j !== i) }))}</li>)}</ul>
          <Button type="button" size="sm" variant="ghost" className="mt-1.5" onClick={() => set({ welcomeGuide: [...form.welcomeGuide, ""] })}><Plus aria-hidden />Add a point</Button>
        </fieldset>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Policy summaries</legend>
          <ul className="flex flex-col gap-2">{form.policies.map((p, i) => <li key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[14rem_1fr_auto]"><Input aria-label={`Policy ${i + 1} title`} className="h-10" maxLength={80} placeholder="Title" value={p.title} onChange={(e) => set({ policies: form.policies.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })} /><Input aria-label={`Policy ${i + 1} summary`} className="h-10" maxLength={400} placeholder="One-line summary" value={p.summary} onChange={(e) => set({ policies: form.policies.map((x, j) => (j === i ? { ...x, summary: e.target.value } : x)) })} />{remove(p.title || `policy ${i + 1}`, () => set({ policies: form.policies.filter((_, j) => j !== i) }))}</li>)}</ul>
          <Button type="button" size="sm" variant="ghost" className="mt-1.5" onClick={() => set({ policies: [...form.policies, { title: "", summary: "" }] })}><Plus aria-hidden />Add a policy</Button>
        </fieldset>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Questions and answers</legend>
          <ul className="flex flex-col gap-2">{form.faqs.map((q, i) => <li key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[18rem_1fr_auto]"><Input aria-label={`Question ${i + 1}`} className="h-10" maxLength={200} placeholder="Question" value={q.question} onChange={(e) => set({ faqs: form.faqs.map((x, j) => (j === i ? { ...x, question: e.target.value } : x)) })} /><Input aria-label={`Answer ${i + 1}`} className="h-10" maxLength={600} placeholder="Answer" value={q.answer} onChange={(e) => set({ faqs: form.faqs.map((x, j) => (j === i ? { ...x, answer: e.target.value } : x)) })} />{remove(`question ${i + 1}`, () => set({ faqs: form.faqs.filter((_, j) => j !== i) }))}</li>)}</ul>
          <Button type="button" size="sm" variant="ghost" className="mt-1.5" onClick={() => set({ faqs: [...form.faqs, { question: "", answer: "" }] })}><Plus aria-hidden />Add a question</Button>
        </fieldset>
        {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
        <div><Button type="submit" disabled={!draft || save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save portal content</Button></div>
      </form>
    </Panel>
  );
}

// ── Users and roles ──

interface UserRow { id: string; name: string; email: string; systemRole: SystemRole; isActive: boolean; lastLoginAt: string | null; twoFactor: boolean; jobTitle: string | null; hasLeft: boolean; isSelf: boolean; directReports: number; suggestion: SystemRole | null }

export function Users() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["settings", "users"], queryFn: () => api<UserRow[]>("/settings/users") });
  const [confirm, setConfirm] = useState<{ kind: "role" | "deactivate" | "reactivate" | "reset2fa"; user: UserRow; role?: SystemRole } | null>(null);
  const [link, setLink] = useState<{ user: UserRow; link: string; hours: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const change = useWorkAction(KEYS, (v: { id: string; body: object }) => api(`/settings/users/${v.id}`, { method: "PATCH", body: v.body }), "Saved. They have been signed out so the change takes effect.");
  const reset2fa = useWorkAction(KEYS, (id: string) => api(`/settings/users/${id}/reset-2fa`, { method: "POST" }), "Two-step sign-in was reset. They have been told to set it up again.");
  const resetLink = useWorkAction(KEYS, (u: UserRow) => api<{ link: string; expiresInHours: number }>(`/settings/users/${u.id}/reset-link`, { method: "POST" }));
  if (isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const busy = change.isPending || reset2fa.isPending;
  const toReview = data.filter((u) => u.suggestion && !u.isSelf);
  const run = () => {
    const c = confirm!;
    const done = { onSuccess: () => setConfirm(null), onError: () => setConfirm(null) };
    if (c.kind === "reset2fa") reset2fa.mutate(c.user.id, done);
    else change.mutate({ id: c.user.id, body: c.kind === "role" ? { systemRole: c.role } : { isActive: c.kind === "reactivate" } }, done);
  };
  return (
    <>
      {toReview.length ? (
        <div role="note" className="mb-5 rounded-xl border border-status-risk/30 bg-status-risk/8 px-4 py-3 text-sm">
          <p className="font-medium">{toReview.length === 1 ? "One login role may no longer fit" : `${toReview.length} login roles may no longer fit`}</p>
          <p className="mt-0.5 text-muted-foreground">From who reports to whom in the records. Nothing changes unless you change it.</p>
          <ul className="mt-2 flex flex-col gap-2">
            {toReview.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
                <span>{u.suggestion === "MANAGER" ? <><span className="font-medium">{u.name}</span> has {u.directReports} {u.directReports === 1 ? "person" : "people"} reporting to them but an employee login, so they cannot see or manage their team.</> : <><span className="font-medium">{u.name}</span> has a manager login but nobody reports to them.</>}</span>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm({ kind: "role", user: u, role: u.suggestion! })}>Make {ROLE_LABEL[u.suggestion!]}</Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="panel relative overflow-x-auto">
        <table className="w-full min-w-[52rem] text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr><th scope="col" className="py-2.5 pr-3 pl-5 text-left font-medium">Person</th><th scope="col" className="px-3 py-2.5 text-left font-medium">Role</th><th scope="col" className="px-3 py-2.5 text-left font-medium">Two-step</th><th scope="col" className="px-3 py-2.5 text-left font-medium">Last sign-in</th><th scope="col" className="py-2.5 pr-5 pl-3"><span className="sr-only">Actions</span></th></tr>
          </thead>
          <tbody>
            {data.map((u) => (
              <tr key={u.id} className={cn("border-b last:border-0", !u.isActive && "text-muted-foreground")}>
                <th scope="row" className="py-2.5 pr-3 pl-5 text-left font-normal">
                  <span className="block font-medium">{u.name}{u.isSelf ? <span className="ml-2 text-xs font-normal text-muted-foreground">You</span> : null}</span>
                  <span className="block text-xs text-muted-foreground">{u.email}{u.hasLeft ? " · has left" : ""}{u.directReports ? ` · ${u.directReports} reporting` : ""}</span>
                </th>
                <td className="px-3 py-2">
                  <NativeSelect aria-label={`Role for ${u.name}`} className="h-9 w-44" value={u.systemRole} disabled={u.isSelf || !u.isActive || busy} onChange={(e) => setConfirm({ kind: "role", user: u, role: e.target.value as SystemRole })}>{ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</NativeSelect>
                </td>
                <td className="px-3 py-2.5">{u.twoFactor ? <Pill tone="ready">On</Pill> : <Pill>Off</Pill>}</td>
                <td className="px-3 py-2.5 text-muted-foreground">{!u.isActive ? <Pill tone="blocked">Deactivated</Pill> : u.lastLoginAt ? timeAgo(u.lastLoginAt) : "Never"}</td>
                <td className="py-1.5 pr-5 pl-3">
                  {u.isSelf ? null : (
                    <div className="flex justify-end gap-1">
                      {u.isActive ? <Button size="sm" variant="ghost" disabled={resetLink.isPending} onClick={() => resetLink.mutate(u, { onSuccess: (r) => { setCopied(false); setLink({ user: u, link: r.link, hours: r.expiresInHours }); } })}><KeyRound aria-hidden />Reset link</Button> : null}
                      {u.isActive && u.twoFactor ? <Button size="sm" variant="ghost" onClick={() => setConfirm({ kind: "reset2fa", user: u })}><ShieldOff aria-hidden />Reset two-step</Button> : null}
                      <Button size="sm" variant="ghost" onClick={() => setConfirm({ kind: u.isActive ? "deactivate" : "reactivate", user: u })}>{u.isActive ? "Deactivate" : "Reactivate"}</Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">Logins are created by inviting an employee from their profile. You cannot change your own role or deactivate yourself.</p>
      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm?.kind === "role" ? `Make ${confirm.user.name} ${ROLE_LABEL[confirm.role!]}?` : confirm?.kind === "reset2fa" ? `Reset two-step sign-in for ${confirm.user.name}?` : confirm?.kind === "deactivate" ? `Deactivate ${confirm.user.name}'s login?` : `Reactivate ${confirm?.user.name}'s login?`}
        description={confirm?.kind === "role" ? `This changes what they can see and do everywhere. They are signed out and sign back in as ${ROLE_LABEL[confirm.role!]}.` : confirm?.kind === "reset2fa" ? "For someone who has lost their phone and recovery codes. They sign in with their password alone until they set it up again. Make sure it is really them asking." : confirm?.kind === "deactivate" ? "They are signed out now and cannot sign in. Their records are kept." : "They will be able to sign in again with their existing password."}
        confirmLabel={confirm?.kind === "role" ? "Change role" : confirm?.kind === "reset2fa" ? "Reset two-step" : confirm?.kind === "deactivate" ? "Deactivate" : "Reactivate"}
        destructive={confirm?.kind === "deactivate" || confirm?.kind === "reset2fa"}
        pending={busy}
        onConfirm={run}
      />
      <Dialog open={!!link} onOpenChange={(o) => !o && setLink(null)}>
        <DialogContent className="glass sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Reset link for {link?.user.name}</DialogTitle>
            <DialogDescription>Send it to them by a channel you trust. It works once, expires in {link?.hours} hours, and is not shown again. It does not bypass their two-step sign-in.</DialogDescription>
          </DialogHeader>
          <p className="rounded-xl bg-muted/60 p-3 font-mono text-xs break-all select-all">{link?.link}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => void navigator.clipboard.writeText(link!.link).then(() => setCopied(true))}>{copied ? <Check aria-hidden /> : <Copy aria-hidden />}{copied ? "Copied" : "Copy link"}</Button>
            <Button onClick={() => setLink(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ── Retention ──

interface RetentionPolicy { readNotificationsDays: number; assistantConversationDays: number; closedTicketMonths: number; departedDetailsMonths: number; auditTrailMonths: number }
interface RetentionData { policy: RetentionPolicy; preview: { notifications: number; conversations: number; tickets: number; leavers: { name: string; lastWorkingDay: string }[]; auditEntries: number }; lastRun: { createdAt: string; summary: string } | null }
const PERIODS: { key: keyof RetentionPolicy; label: string; unit: string; hint: string }[] = [
  { key: "departedDetailsMonths", label: "Personal details of former employees", unit: "months after their last day", hint: "Identity numbers, bank account, address, phone, and the proof documents." },
  { key: "readNotificationsDays", label: "Read notifications", unit: "days", hint: "Unread ones are never removed." },
  { key: "assistantConversationDays", label: "Assistant conversations", unit: "days since last used", hint: "" },
  { key: "closedTicketMonths", label: "Resolved helpdesk tickets", unit: "months", hint: "" },
  { key: "auditTrailMonths", label: "Audit trail", unit: "months", hint: "At least 12. Check your legal obligations before shortening this." },
];

export function Retention() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["settings", "retention"], queryFn: () => api<RetentionData>("/settings/retention") });
  const [draft, setDraft] = useState<RetentionPolicy | null>(null);
  const [problem, setProblem] = useState<string>();
  const [running, setRunning] = useState(false);
  const [typed, setTyped] = useState("");
  const form = draft ?? data?.policy;
  const save = useWorkAction(KEYS, () => api("/settings/retention", { method: "PUT", body: form }), "Retention periods saved. Nothing is deleted until you run it.");
  const run = useWorkAction(KEYS, () => api<{ notifications: number; conversations: number; tickets: number; leavers: number; auditEntries: number; filesFailed: number }>("/settings/retention/run", { method: "POST", body: { confirm: typed } }), (r) => `Done. Removed ${r.notifications} notifications, ${r.conversations} conversations, ${r.tickets} tickets, details of ${r.leavers} former employee${r.leavers === 1 ? "" : "s"} and ${r.auditEntries} audit entries.${r.filesFailed ? ` ${r.filesFailed} file(s) could not be removed from storage.` : ""}`);
  if (isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (error || !form) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const p = data.preview;
  const nothing = p.notifications + p.conversations + p.tickets + p.auditEntries + p.leavers.length === 0;
  return (
    <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-2">
      <Panel title="How long data is kept" description="Pay, leave, attendance, timesheets and employment records are never removed here.">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: () => setDraft(null), onError: (err) => setProblem(firstProblem(err)) }); }}>
          {PERIODS.map((f) => (
            <Field key={f.key} label={f.label} hint={f.hint || undefined}>
              <div className="flex items-center gap-2"><Input className="h-10 w-28" type="number" min={1} value={form[f.key]} onChange={(e) => { setDraft({ ...form, [f.key]: Number(e.target.value) }); setProblem(undefined); }} /><span className="text-sm text-muted-foreground">{f.unit}</span></div>
            </Field>
          ))}
          {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
          <div><Button type="submit" disabled={!draft || save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Save periods</Button></div>
        </form>
      </Panel>
      <Panel title="What a run would remove now" description={data.lastRun ? `Last run ${formatDate(data.lastRun.createdAt)}` : "Retention has never been run"}>
        {draft ? <p className="mb-3 rounded-lg bg-status-risk/10 px-3 py-2 text-sm">Save the periods to see what they would remove.</p> : null}
        <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-2 text-sm">
          <dt>Read notifications</dt><dd className="text-right tabular-nums">{p.notifications}</dd>
          <dt>Assistant conversations</dt><dd className="text-right tabular-nums">{p.conversations}</dd>
          <dt>Resolved helpdesk tickets</dt><dd className="text-right tabular-nums">{p.tickets}</dd>
          <dt>Audit trail entries</dt><dd className="text-right tabular-nums">{p.auditEntries}</dd>
          <dt>Former employees whose personal details would be deleted</dt><dd className="text-right tabular-nums">{p.leavers.length}</dd>
        </dl>
        {p.leavers.length ? <ul className="mt-2 rounded-xl bg-muted/50 px-3 py-2 text-sm">{p.leavers.map((l) => <li key={l.name + l.lastWorkingDay}>{l.name} <span className="text-xs text-muted-foreground">· left {formatDate(l.lastWorkingDay)}</span></li>)}</ul> : null}
        <p className="mt-4 text-xs text-muted-foreground">Retention never runs by itself. Deleted data cannot be recovered from NEXORA; if you keep backups, it remains in them until they expire.</p>
        <Button className="mt-4" variant="destructive" disabled={nothing || !!draft} onClick={() => { setTyped(""); setRunning(true); }}><Trash2 aria-hidden />{nothing ? "Nothing to remove" : "Run retention now"}</Button>
      </Panel>
      <Dialog open={running} onOpenChange={(o) => !o && !run.isPending && setRunning(false)}>
        <DialogContent className="glass sm:max-w-md">
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); run.mutate(undefined, { onSettled: () => setRunning(false) }); }}>
            <DialogHeader>
              <DialogTitle>Delete this data for good?</DialogTitle>
              <DialogDescription>Exactly what the preview lists will be removed{p.leavers.length ? `, including the identity and bank details of ${p.leavers.map((l) => l.name).join(", ")}` : ""}. This cannot be undone.</DialogDescription>
            </DialogHeader>
            <Field label="Type DELETE to confirm"><Input className="h-10" autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} /></Field>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={run.isPending} onClick={() => setRunning(false)}>Cancel</Button>
              <Button type="submit" variant="destructive" disabled={run.isPending || typed !== "DELETE"}>{run.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Delete</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
