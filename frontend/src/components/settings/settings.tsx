"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MyResignation } from "@/components/people/resignation";
import QRCode from "qrcode";
import { Check, CircleAlert, Copy, FileText, Loader2, LogOut, MonitorSmartphone, Plus, ShieldCheck, ShieldOff } from "lucide-react";
import { useState } from "react";
import { Field } from "@/components/shared/field";
import { PageHeader } from "@/components/shared/page-header";
import { Panel } from "@/components/shared/panel";
import { Pill } from "@/components/shared/pill";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { TAB_CLASS } from "@/components/leave/leave";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import { ROLE_LABEL, useCan, useMe, type SystemRole } from "@/lib/auth";
import { formatDate, timeAgo } from "@/lib/format";
import { useLinkedTab } from "@/lib/time";
import { useWorkAction } from "@/lib/workplace";
import { cn } from "@/lib/utils";
import { Organisation, Retention, Users } from "./admin";

const KEYS = ["account", "me", "policies", "settings"];
const fieldsOf = (err: unknown) => (err instanceof ApiError ? (err.fields ?? {}) : {});

export function Settings() {
  const linked = useLinkedTab();
  const [chosen, setChosen] = useState<string | null>(null);
  const me = useMe();
  const admin = useCan("settings:manage");
  const toRead = me.data?.policiesToRead ?? 0;
  const tabs = [
    { value: "security", label: "Account and security", show: true },
    { value: "policies", label: toRead ? `Policies (${toRead})` : "Policies", show: true },
    { value: "leaving", label: "Leaving the company", show: !!me.data?.user.employeeId },
    { value: "organisation", label: "Organisation", show: admin },
    { value: "users", label: "Users and roles", show: admin },
    { value: "retention", label: "Data retention", show: admin },
  ].filter((t) => t.show);
  const tab = chosen ?? (tabs.some((t) => t.value === linked) ? linked! : "security");
  return (
    <>
      <PageHeader title="Settings" description="Your account, the policies you are asked to accept, and for administrators the organisation's settings." />
      {me.data?.user.mustSetUpTwoFactor ? (
        <div role="alert" className="mb-5 flex items-start gap-2.5 rounded-xl border border-status-risk/30 bg-status-risk/8 px-4 py-3 text-sm">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-status-risk" aria-hidden />
          <p><span className="font-medium">Your organisation requires two-step sign-in for your role.</span> Turn it on below to use the rest of the application.</p>
        </div>
      ) : null}
      <Tabs value={tab} onValueChange={(v) => setChosen(String(v))} className="gap-5">
        <div className="overflow-x-auto"><TabsList variant="line" className="h-10 gap-1 border-b">{tabs.map((t) => <TabsTrigger key={t.value} value={t.value} className={TAB_CLASS}>{t.label}</TabsTrigger>)}</TabsList></div>
        <TabsContent value="security"><Security /></TabsContent>
        <TabsContent value="policies"><Policies /></TabsContent>
        <TabsContent value="leaving"><MyResignation /></TabsContent>
        {admin ? <TabsContent value="organisation"><Organisation /></TabsContent> : null}
        {admin ? <TabsContent value="users"><Users /></TabsContent> : null}
        {admin ? <TabsContent value="retention"><Retention /></TabsContent> : null}
      </Tabs>
    </>
  );
}

// ── Account and security: the person's own password, second step and sessions ──

interface Account {
  name: string;
  email: string;
  systemRole: SystemRole;
  lastLoginAt: string | null;
  passwordChangedAt: string | null;
  twoFactor: { enabled: boolean; enabledAt: string | null; recoveryCodesLeft: number; required: boolean };
  sessions: { id: string; userAgent: string | null; ipAddress: string | null; createdAt: string; current: boolean }[];
}

/** "Chrome on Windows" from a user-agent string. Good enough to recognise your own devices. */
function device(ua: string | null): string {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "A browser";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "an unknown system";
  return `${browser} on ${os}`;
}

function Security() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["account"], queryFn: () => api<Account>("/account") });
  const [dialog, setDialog] = useState<"setup" | "disable" | "codes" | null>(null);
  const end = useWorkAction(KEYS, (id: string) => api(`/account/sessions/${id}`, { method: "DELETE" }), "That device was signed out.");
  const endOthers = useWorkAction(KEYS, () => api<{ ended: number }>("/account/sessions/revoke-others", { method: "POST" }), (r) => (r.ended ? `Signed out of ${r.ended} other device${r.ended === 1 ? "" : "s"}.` : "You are not signed in anywhere else."));
  if (isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const tf = data.twoFactor;
  return (
    <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-2">
      <Panel title="Your account">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          <dt className="text-muted-foreground">Name</dt><dd>{data.name}</dd>
          <dt className="text-muted-foreground">Email</dt><dd className="break-all">{data.email}</dd>
          <dt className="text-muted-foreground">Role</dt><dd>{ROLE_LABEL[data.systemRole]}</dd>
          <dt className="text-muted-foreground">Last sign-in</dt><dd>{data.lastLoginAt ? timeAgo(data.lastLoginAt) : "—"}</dd>
        </dl>
        <p className="mt-4 text-xs text-muted-foreground">Your name, email and role are managed by People Operations and administrators.</p>
      </Panel>
      <PasswordForm changedAt={data.passwordChangedAt} />
      <Panel title="Two-step sign-in" description="A code from an authenticator app on your phone, as well as your password" action={<Pill tone={tf.enabled ? "ready" : tf.required ? "blocked" : "muted"}>{tf.enabled ? "On" : tf.required ? "Required, not set up" : "Off"}</Pill>}>
        {tf.enabled ? (
          <>
            <p className="text-sm">On since {tf.enabledAt ? formatDate(tf.enabledAt) : "setup"}. <span className={cn(tf.recoveryCodesLeft <= 3 && "font-medium text-status-risk")}>{tf.recoveryCodesLeft} recovery code{tf.recoveryCodesLeft === 1 ? "" : "s"} left.</span></p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setDialog("codes")}>New recovery codes</Button>
              {tf.required ? null : <Button variant="ghost" onClick={() => setDialog("disable")}><ShieldOff aria-hidden />Turn off</Button>}
            </div>
            {tf.required ? <p className="mt-3 text-xs text-muted-foreground">Your organisation requires it for your role, so it cannot be turned off.</p> : null}
          </>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">If someone learns your password, they still cannot sign in without your phone. Works with Google Authenticator, Microsoft Authenticator, 1Password and similar apps.</p>
            <Button className="mt-4" onClick={() => setDialog("setup")}><ShieldCheck aria-hidden />Set up two-step sign-in</Button>
          </>
        )}
      </Panel>
      <Panel title="Where you are signed in" bodyClassName="px-0 pb-0" action={data.sessions.length > 1 ? <Button size="sm" variant="outline" disabled={endOthers.isPending} onClick={() => endOthers.mutate()}><LogOut aria-hidden />Sign out everywhere else</Button> : null}>
        <ul className="divide-y">
          {data.sessions.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-5 py-3">
              <MonitorSmartphone className="size-5 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{device(s.userAgent)}{s.current ? <span className="ml-2 text-xs font-normal text-status-ready">This device</span> : null}</p>
                <p className="text-xs text-muted-foreground">Signed in {timeAgo(s.createdAt)}{s.ipAddress ? ` · ${s.ipAddress}` : ""}</p>
              </div>
              {s.current ? null : <Button size="sm" variant="ghost" disabled={end.isPending} onClick={() => end.mutate(s.id)}>Sign out</Button>}
            </li>
          ))}
        </ul>
      </Panel>
      <TwoFactorSetup open={dialog === "setup"} onClose={() => setDialog(null)} />
      <Reauthenticate kind={dialog === "disable" || dialog === "codes" ? dialog : null} onClose={() => setDialog(null)} />
    </div>
  );
}

function PasswordForm({ changedAt }: { changedAt: string | null }) {
  const blank = { password: "", newPassword: "", again: "" };
  const [form, setForm] = useState(blank);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useWorkAction(KEYS, () => api("/account/password", { method: "POST", body: { password: form.password, newPassword: form.newPassword } }), "Password changed. Other devices were signed out.");
  const set = (patch: Partial<typeof form>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  return (
    <Panel title="Password" description={changedAt ? `Last changed ${formatDate(changedAt)}` : "Not changed since the account was created"}>
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (form.newPassword !== form.again) return setErrors({ again: "The two passwords do not match." }); save.mutate(undefined, { onSuccess: () => setForm(blank), onError: (err) => setErrors(fieldsOf(err)) }); }}>
        <Field label="Current password" required error={errors.password}><Input type="password" autoComplete="current-password" className="h-10" value={form.password} onChange={(e) => set({ password: e.target.value })} /></Field>
        <Field label="New password" required error={errors.newPassword} hint="At least 10 characters."><Input type="password" autoComplete="new-password" className="h-10" value={form.newPassword} onChange={(e) => set({ newPassword: e.target.value })} /></Field>
        <Field label="Type it again" required error={errors.again}><Input type="password" autoComplete="new-password" className="h-10" value={form.again} onChange={(e) => set({ again: e.target.value })} /></Field>
        <div><Button type="submit" disabled={save.isPending || !form.password || !form.newPassword}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}Change password</Button></div>
      </form>
    </Panel>
  );
}

/** Recovery codes are shown exactly once. The dialog cannot be dismissed by accident. */
function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Save your recovery codes</DialogTitle>
        <DialogDescription>Each one signs you in once if you lose your phone. They will not be shown again: keep them somewhere safe, not on the phone itself.</DialogDescription>
      </DialogHeader>
      <ul className="grid grid-cols-2 gap-2 rounded-xl bg-muted/60 p-4 font-mono text-sm tabular-nums">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => void navigator.clipboard.writeText(codes.join("\n")).then(() => setCopied(true))}>{copied ? <Check aria-hidden /> : <Copy aria-hidden />}{copied ? "Copied" : "Copy"}</Button>
        <Button type="button" onClick={onDone}>I have saved them</Button>
      </DialogFooter>
    </>
  );
}

function TwoFactorSetup({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [step, setStep] = useState<"password" | "scan" | "codes">("password");
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) { setWasOpen(open); if (open) { setStep("password"); setPassword(""); setSetup(null); setCode(""); setCodes([]); setError(undefined); } }
  const start = useWorkAction([], async () => {
    const r = await api<{ secret: string; otpauthUrl: string }>("/account/2fa/setup", { method: "POST", body: { password } });
    // Drawn in the browser: the secret is never sent to anyone else to make the picture.
    return { secret: r.secret, qr: await QRCode.toDataURL(r.otpauthUrl, { margin: 1, width: 200 }) };
  });
  const enable = useWorkAction(KEYS, () => api<{ recoveryCodes: string[] }>("/account/2fa/enable", { method: "POST", body: { code } }), "Two-step sign-in is on.");
  const busy = start.isPending || enable.isPending;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && step !== "codes" && onClose()}>
      <DialogContent className="glass sm:max-w-md">
        {step === "codes" ? <RecoveryCodes codes={codes} onDone={onClose} /> : step === "password" ? (
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); start.mutate(undefined, { onSuccess: (s) => { setSetup(s); setStep("scan"); setError(undefined); }, onError: (err) => setError(fieldsOf(err).password ?? errorMessage(err)) }); }}>
            <DialogHeader><DialogTitle>Set up two-step sign-in</DialogTitle><DialogDescription>First, confirm it is you.</DialogDescription></DialogHeader>
            <Field label="Your password" required error={error}><Input type="password" autoFocus autoComplete="current-password" className="h-10" value={password} onChange={(e) => { setPassword(e.target.value); setError(undefined); }} /></Field>
            <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || !password}>{busy ? <Loader2 className="animate-spin" aria-hidden /> : null}Continue</Button></DialogFooter>
          </form>
        ) : (
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); enable.mutate(undefined, { onSuccess: (r) => { setCodes(r.recoveryCodes); setStep("codes"); }, onError: (err) => setError(fieldsOf(err).code ?? errorMessage(err)) }); }}>
            <DialogHeader><DialogTitle>Scan this with your authenticator app</DialogTitle><DialogDescription>Then enter the six-digit code it shows. Nothing changes until the code is accepted.</DialogDescription></DialogHeader>
            {setup ? (
              <div className="flex flex-col items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element -- a data URL generated in the browser */}
                <img src={setup.qr} alt="QR code for your authenticator app" width={200} height={200} className="rounded-lg bg-white p-2" />
                <p className="text-center text-xs text-muted-foreground">Cannot scan? Enter this key by hand:<br /><span className="font-mono text-sm break-all text-foreground select-all">{setup.secret.match(/.{4}/g)?.join(" ")}</span></p>
              </div>
            ) : null}
            <Field label="Code from the app" required error={error}><Input autoFocus autoComplete="one-time-code" inputMode="numeric" maxLength={7} className="h-11 text-center text-lg tracking-[0.3em] tabular-nums" value={code} onChange={(e) => { setCode(e.target.value); setError(undefined); }} /></Field>
            <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || code.trim().length < 6}>{busy ? <Loader2 className="animate-spin" aria-hidden /> : <ShieldCheck aria-hidden />}Turn on</Button></DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Turning two-step sign-in off, or replacing recovery codes: both need the password and a current code. */
function Reauthenticate({ kind, onClose }: { kind: "disable" | "codes" | null; onClose: () => void }) {
  const [form, setForm] = useState({ password: "", code: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [codes, setCodes] = useState<string[] | null>(null);
  const [shown, setShown] = useState<typeof kind>(null);
  if (kind !== shown) { setShown(kind); if (kind) { setForm({ password: "", code: "" }); setErrors({}); setCodes(null); } }
  const act = useWorkAction(KEYS, () => api<{ recoveryCodes?: string[] }>(shown === "codes" ? "/account/2fa/recovery-codes" : "/account/2fa/disable", { method: "POST", body: form }), shown === "codes" ? "New recovery codes created. The old ones no longer work." : "Two-step sign-in is off.");
  const set = (patch: Partial<typeof form>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); };
  return (
    <Dialog open={!!kind} onOpenChange={(o) => !o && !act.isPending && !codes && onClose()}>
      <DialogContent className="glass sm:max-w-md">
        {codes ? <RecoveryCodes codes={codes} onDone={onClose} /> : (
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); act.mutate(undefined, { onSuccess: (r) => (r.recoveryCodes ? setCodes(r.recoveryCodes) : onClose()), onError: (err) => setErrors(Object.keys(fieldsOf(err)).length ? fieldsOf(err) : { code: errorMessage(err) }) }); }}>
            <DialogHeader>
              <DialogTitle>{shown === "codes" ? "Create new recovery codes" : "Turn off two-step sign-in"}</DialogTitle>
              <DialogDescription>{shown === "codes" ? "Your current recovery codes stop working." : "Your account will be protected by your password alone."}</DialogDescription>
            </DialogHeader>
            <Field label="Your password" required error={errors.password}><Input type="password" autoFocus autoComplete="current-password" className="h-10" value={form.password} onChange={(e) => set({ password: e.target.value })} /></Field>
            <Field label="Code" required error={errors.code} hint="From the app, or a recovery code."><Input autoComplete="one-time-code" maxLength={20} className="h-10" value={form.code} onChange={(e) => set({ code: e.target.value })} /></Field>
            <DialogFooter><Button type="button" variant="outline" disabled={act.isPending} onClick={onClose}>Cancel</Button><Button type="submit" variant={shown === "disable" ? "destructive" : "default"} disabled={act.isPending || !form.password || form.code.trim().length < 6}>{act.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}{shown === "codes" ? "Create codes" : "Turn off"}</Button></DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── Policies ──

interface PolicyFile { name: string; size: number }
interface Policy { id: string; file: PolicyFile | null; title: string; body: string; kind: "POLICY" | "PRIVACY"; version: number; publishedAt: string; requiresAcknowledgement: boolean; acknowledgedAt: string | null; acceptedOlderVersion: boolean }
interface AdminPolicy { id: string; file: PolicyFile | null; title: string; body: string; kind: "POLICY" | "PRIVACY"; version: number; requiresAcknowledgement: boolean; isActive: boolean; accepted: number }

function Policies() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["policies", "mine"], queryFn: () => api<{ canManage: boolean; items: Policy[] }>("/policies") });
  const [open, setOpen] = useState<string | null>(null);
  const accept = useWorkAction(KEYS, (p: Policy) => api(`/policies/${p.id}/acknowledge`, { method: "POST", body: { version: p.version } }), "Accepted. The date has been recorded.");
  if (isPending) return <Skeleton className="h-64 rounded-2xl" />;
  if (error) return <div className="panel"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  return (
    <div className="flex flex-col gap-5">
      {data.items.length === 0 ? <div className="panel"><EmptyState icon={FileText} title="No policies have been published" /></div> : (
        <ul className="flex flex-col gap-3">
          {data.items.map((p) => {
            const due = p.requiresAcknowledgement && !p.acknowledgedAt;
            const expanded = open === p.id || (open === null && due && data.items.find((x) => x.requiresAcknowledgement && !x.acknowledgedAt)?.id === p.id);
            return (
              <li key={p.id} className="panel">
                <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? "" : p.id)} className="flex w-full items-center gap-4 px-5 py-4 text-left">
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">{p.title}</span>
                    <span className="block text-xs text-muted-foreground">Version {p.version} · published {formatDate(p.publishedAt)}{p.kind === "PRIVACY" ? " · about your personal data" : ""}</span>
                  </span>
                  {!p.requiresAcknowledgement ? <Pill>For information</Pill> : p.acknowledgedAt ? <Pill tone="ready">Accepted {formatDate(p.acknowledgedAt)}</Pill> : <Pill tone="risk">{p.acceptedOlderVersion ? "Changed: accept again" : "To read and accept"}</Pill>}
                </button>
                {expanded ? (
                  <div className="border-t px-5 py-4">
                    <p className="max-w-3xl text-sm leading-relaxed whitespace-pre-wrap">{p.body}</p>
                    {p.file ? <a href={`/api/policies/${p.id}/file`} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"><FileText className="size-4" aria-hidden />Open the full document: {p.file.name} <span className="font-normal text-muted-foreground">(PDF, {Math.max(1, Math.round(p.file.size / 1024))} KB)</span></a> : null}
                    {due ? (
                      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
                        <Button disabled={accept.isPending} onClick={() => accept.mutate(p)}>{accept.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}I have read and accept this</Button>
                        <p className="text-xs text-muted-foreground">Your acceptance is recorded with today&apos;s date and this version.</p>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {data.canManage ? <PolicyAdmin /> : null}
    </div>
  );
}

function PolicyAdmin() {
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["policies", "admin"], queryFn: () => api<{ people: number; items: AdminPolicy[] }>("/policies/admin") });
  const [editing, setEditing] = useState<AdminPolicy | "new" | null>(null);
  const [report, setReport] = useState<AdminPolicy | null>(null);
  return (
    <Panel title="Publish and track" description="For People Operations. Who has accepted the current version of each document." bodyClassName="px-0 pb-0" action={<Button size="sm" variant="outline" onClick={() => setEditing("new")}><Plus aria-hidden />New policy</Button>}>
      {isPending ? <Skeleton className="mx-5 mb-5 h-24" /> : error ? <ErrorState message={errorMessage(error)} onRetry={() => refetch()} /> : (
        <ul className="divide-y">
          {data.items.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{p.title}{p.isActive ? null : <span className="ml-2 text-xs font-normal text-muted-foreground">Withdrawn</span>}</p>
                <p className="text-xs text-muted-foreground">Version {p.version}{p.kind === "PRIVACY" ? " · privacy notice" : ""}{p.file ? ` · ${p.file.name}` : ""}</p>
              </div>
              {p.requiresAcknowledgement && p.isActive ? <button type="button" className="text-sm underline-offset-4 hover:underline" onClick={() => setReport(p)}><span className={cn("font-semibold tabular-nums", p.accepted < data.people && "text-status-risk")}>{p.accepted} of {data.people}</span> accepted</button> : <span className="text-sm text-muted-foreground">No acceptance needed</span>}
              <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>Edit</Button>
            </li>
          ))}
        </ul>
      )}
      <PolicyDialog value={editing} onClose={() => setEditing(null)} />
      <AcceptanceReport policy={report} onClose={() => setReport(null)} />
    </Panel>
  );
}

function PolicyDialog({ value, onClose }: { value: AdminPolicy | "new" | null; onClose: () => void }) {
  const existing = value && value !== "new" ? value : null;
  const blank = { title: "", body: "", kind: "POLICY" as "POLICY" | "PRIVACY", requiresAcknowledgement: true, isActive: true, newVersion: false };
  const [form, setForm] = useState(blank);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string>();
  const [shown, setShown] = useState<typeof value>(null);
  const [file, setFile] = useState<File | null>(null);
  const [removeFile, setRemoveFile] = useState(false);
  if (value !== shown) { setShown(value); if (value) { setFile(null); setRemoveFile(false); setForm(existing ? { title: existing.title, body: existing.body, kind: existing.kind, requiresAcknowledgement: existing.requiresAcknowledgement, isActive: existing.isActive, newVersion: false } : blank); setErrors({}); setProblem(undefined); } }
  const qc = useQueryClient();
  // Checked before anything is sent, so a bad file does not leave a policy published without its document.
  const pickFile = async (input: HTMLInputElement) => {
    const chosen = input.files?.[0] ?? null;
    setProblem(undefined);
    setRemoveFile(false);
    if (chosen && (await chosen.slice(0, 5).text()) !== "%PDF-") {
      input.value = "";
      setFile(null);
      return setProblem("This file is not a PDF. Export the document as a PDF and choose it again.");
    }
    setFile(chosen);
  };
  // One action: the text first, then the document. Each step must succeed before the next one runs.
  const save = useWorkAction(KEYS, async () => {
    const saved = await api<{ id: string }>(existing ? `/policies/${existing.id}` : "/policies", { method: existing ? "PUT" : "POST", body: form });
    if (removeFile && existing?.file && !file) await api(`/policies/${saved.id}/file`, { method: "DELETE" });
    if (file) { const body = new FormData(); body.append("file", file); await api(`/policies/${saved.id}/file`, { method: "POST", body }); }
  }, existing ? (form.newVersion ? "New version published. Everyone has been asked to accept it." : "Saved.") : "Published. Everyone has been asked to read it.");
  const set = (patch: Partial<typeof form>) => { setForm((f) => ({ ...f, ...patch })); setErrors({}); setProblem(undefined); };
  // The document is part of what people accept, so changing it counts like changing the text.
  const textChanged = !!existing && (form.body !== existing.body || !!file || (removeFile && !!existing.file));
  return (
    <Dialog open={!!value} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: onClose, onError: (err) => { void qc.invalidateQueries({ queryKey: ["policies"] }); setErrors(fieldsOf(err)); if (!Object.keys(fieldsOf(err)).length) setProblem(errorMessage(err)); } }); }}>
          <DialogHeader><DialogTitle>{existing ? `Edit “${existing.title}”` : "New policy"}</DialogTitle><DialogDescription>{existing ? "Fixing a typo does not need a new version. Changing what people agree to, including the attached document, does." : "Everyone with a login is asked to read and accept it."}</DialogDescription></DialogHeader>
          <Field label="Title" required error={errors.title}><Input className="h-10" maxLength={120} value={form.title} onChange={(e) => set({ title: e.target.value })} /></Field>
          <Field label="Text" required error={errors.body} hint="Shown on the page. For a long policy, write a summary here and attach the full document."><Textarea rows={10} maxLength={20000} value={form.body} onChange={(e) => set({ body: e.target.value })} /></Field>
          <Field label="Full document (PDF)" hint={existing?.file && !file ? (removeFile ? "The attached document will be removed." : `Attached: ${existing.file.name}. Choose a file to replace it.`) : "Optional. People can open it from the policy."}>
            <Input type="file" accept="application/pdf" className="h-10" onChange={(e) => { void pickFile(e.target); }} />
          </Field>
          {existing?.file && !file ? <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={removeFile} onChange={(e) => { setRemoveFile(e.target.checked); setProblem(undefined); }} />Remove the attached document</label> : null}
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={form.kind === "PRIVACY"} onChange={(e) => set({ kind: e.target.checked ? "PRIVACY" : "POLICY" })} />This is the privacy notice (how personal data is used)</label>
            <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={form.requiresAcknowledgement} onChange={(e) => set({ requiresAcknowledgement: e.target.checked })} />People must accept it</label>
            {existing ? <label className="flex items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-primary" checked={form.isActive} onChange={(e) => set({ isActive: e.target.checked })} />In force</label> : null}
            {textChanged ? <label className="flex items-center gap-2.5 text-sm font-medium"><input type="checkbox" className="size-4 accent-primary" checked={form.newVersion} onChange={(e) => set({ newVersion: e.target.checked })} />Publish as version {existing!.version + 1}: everyone is asked to accept again</label> : null}
          </div>
          {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
          <DialogFooter><Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button><Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}{existing ? "Save" : "Publish"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AcceptanceReport({ policy, onClose }: { policy: AdminPolicy | null; onClose: () => void }) {
  const { data, isPending } = useQuery({ queryKey: ["policies", "report", policy?.id], queryFn: () => api<{ title: string; version: number; people: { id: string; name: string; jobTitle: string | null; acknowledgedAt: string | null }[] }>(`/policies/${policy!.id}/acknowledgements`), enabled: !!policy });
  const waiting = data?.people.filter((p) => !p.acknowledgedAt) ?? [];
  return (
    <Dialog open={!!policy} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="glass max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>{policy?.title}</DialogTitle><DialogDescription>Version {policy?.version}. {data ? `${waiting.length} of ${data.people.length} have not accepted it.` : ""}</DialogDescription></DialogHeader>
        {isPending ? <Skeleton className="h-40" /> : (
          <ul className="divide-y text-sm">
            {[...waiting, ...(data?.people.filter((p) => p.acknowledgedAt) ?? [])].map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 py-2"><span><span className="font-medium">{p.name}</span>{p.jobTitle ? <span className="text-xs text-muted-foreground"> · {p.jobTitle}</span> : null}</span>{p.acknowledgedAt ? <span className="text-xs text-muted-foreground">{formatDate(p.acknowledgedAt)}</span> : <Pill tone="risk">Not yet</Pill>}</li>
            ))}
          </ul>
        )}
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
