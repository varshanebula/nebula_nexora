"use client";

import { useQuery } from "@tanstack/react-query";
import { CircleAlert, CircleCheck, Loader2 } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Logo } from "@/components/app/logo";
import { Field } from "@/components/shared/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, api, errorMessage } from "@/lib/api";

/** Pages reached without a session: asking for a reset, and choosing a new password from a link. */

function Shell({ title, lead, children }: { title: string; lead: string; children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <Logo />
          <h1 className="mt-6 text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{lead}</p>
        </div>
        <div className="glass flex flex-col gap-4 rounded-2xl p-6">{children}</div>
        <p className="mt-5 text-center text-sm"><Link href="/login" className="text-muted-foreground underline-offset-4 hover:underline">Back to sign in</Link></p>
      </div>
    </main>
  );
}
const Problem = ({ children }: { children: React.ReactNode }) => <p role="alert" className="flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />{children}</p>;
const Done = ({ children }: { children: React.ReactNode }) => <p role="status" className="flex items-start gap-2 text-sm"><CircleCheck className="mt-0.5 size-4 shrink-0 text-status-ready" aria-hidden /><span>{children}</span></p>;

export function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string>();
  return (
    <Shell title="Forgot your password?" lead="Enter your work email and we will send a link to choose a new one.">
      {state === "sent" ? (
        <>
          <Done>If <strong className="font-semibold">{email}</strong> has an account, a reset link is on its way. It works once and expires in an hour.</Done>
          <p className="text-sm text-muted-foreground">Nothing arrived? Your organisation may not have email set up. Ask an administrator: they can create a reset link for you.</p>
        </>
      ) : (
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={async (e) => {
            e.preventDefault();
            if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError("Enter a valid email address.");
            setState("sending");
            try {
              await api("/auth/forgot", { method: "POST", body: { email } });
              setState("sent");
            } catch (err) {
              setState("idle");
              setError(err instanceof ApiError && err.status === 429 ? "Too many requests. Wait a minute and try again." : errorMessage(err));
            }
          }}
        >
          <Field label="Work email" error={error}><Input type="email" autoFocus autoComplete="username" className="h-10" value={email} onChange={(e) => { setEmail(e.target.value); setError(undefined); }} /></Field>
          <Button type="submit" size="lg" className="h-10" disabled={state === "sending"}>{state === "sending" ? <Loader2 className="animate-spin" aria-hidden /> : null}Send reset link</Button>
        </form>
      )}
    </Shell>
  );
}

export function ResetPassword() {
  const { token } = useParams<{ token: string }>();
  const link = useQuery({ queryKey: ["reset", token], queryFn: () => api<{ name: string; twoFactor: boolean }>(`/auth/reset/${token}`), retry: false });
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [errors, setErrors] = useState<{ password?: string; again?: string; form?: string }>({});
  const [state, setState] = useState<"idle" | "saving" | "done">("idle");
  if (link.isPending) return <Shell title="Choose a new password" lead="Checking your link…"><Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" aria-label="Loading" /></Shell>;
  if (link.error) return <Shell title="This link no longer works" lead="Reset links work once and expire."><Problem>Ask for a new link from the sign-in page, or from an administrator.</Problem></Shell>;
  if (state === "done") return <Shell title="Password changed" lead="You were signed out everywhere."><Done>Sign in with your new password{link.data.twoFactor ? ". You will still be asked for your two-step code" : ""}.</Done><Button size="lg" className="h-10" nativeButton={false} render={<Link href="/login" />}>Go to sign in</Button></Shell>;
  return (
    <Shell title="Choose a new password" lead={`For ${link.data.name}.`}>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (password.length < 10) return setErrors({ password: "Use at least 10 characters." });
          if (password !== again) return setErrors({ again: "The two passwords do not match." });
          setState("saving");
          try {
            await api(`/auth/reset/${token}`, { method: "POST", body: { password } });
            setState("done");
          } catch (err) {
            setState("idle");
            setErrors(err instanceof ApiError && err.fields?.password ? { password: err.fields.password } : { form: errorMessage(err) });
          }
        }}
      >
        {errors.form ? <Problem>{errors.form}</Problem> : null}
        <Field label="New password" error={errors.password} hint="At least 10 characters."><Input type="password" autoFocus autoComplete="new-password" className="h-10" value={password} onChange={(e) => { setPassword(e.target.value); setErrors({}); }} /></Field>
        <Field label="Type it again" error={errors.again}><Input type="password" autoComplete="new-password" className="h-10" value={again} onChange={(e) => { setAgain(e.target.value); setErrors({}); }} /></Field>
        <Button type="submit" size="lg" className="h-10" disabled={state === "saving"}>{state === "saving" ? <Loader2 className="animate-spin" aria-hidden /> : null}Set password</Button>
      </form>
    </Shell>
  );
}
