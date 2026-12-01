"use client";

import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { CircleAlert, Eye, EyeOff, LinkIcon, Loader2 } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Logo } from "@/components/app/logo";
import { Field } from "@/components/shared/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api, ApiError, errorMessage } from "@/lib/api";
import { DURATION, EASE } from "@/lib/motion";

interface InviteInfo {
  fullName: string;
  organizationName: string;
  signInEmail: string;
  expiresAt: string;
}

export function AcceptInvite() {
  const { token } = useParams<{ token: string }>();
  const { data, error, isPending } = useQuery({ queryKey: ["invite", token], queryFn: () => api<InviteInfo>(`/auth/invite/${token}`), retry: false, staleTime: Infinity });
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [errors, setErrors] = useState<{ password?: string; confirm?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const found: typeof errors = {};
    if (password.length < 10) found.password = "Use at least 10 characters.";
    else if (new Set(password).size < 5) found.password = "Choose something less repetitive.";
    if (confirm !== password) found.confirm = "The two passwords do not match.";
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      await api(`/auth/invite/${token}`, { method: "POST", body: { password } });
      // Signed in. A full load starts the app with the new session.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/portal");
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiError && err.fields?.password) setErrors({ password: err.fields.password });
      else setFormError(errorMessage(err));
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: DURATION.page, ease: EASE }} className="w-full max-w-sm">
        <div className="mb-8 flex justify-center">
          <Logo />
        </div>
        {isPending ? (
          <Skeleton className="h-80 w-full rounded-2xl" />
        ) : error ? (
          <div className="glass rounded-2xl p-6 text-center">
            <span className="mx-auto mb-3 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <LinkIcon className="size-5" aria-hidden />
            </span>
            <h1 className="text-lg font-semibold">This link can&apos;t be used</h1>
            <p className="mt-1 text-sm text-muted-foreground">{errorMessage(error)}</p>
            <Button variant="outline" className="mt-5" nativeButton={false} render={<Link href="/login" />}>
              Go to sign in
            </Button>
          </div>
        ) : (
          <>
            <div className="mb-6 text-center">
              <h1 className="text-2xl font-semibold tracking-tight text-balance">Welcome, {data.fullName.split(" ")[0]}</h1>
              <p className="mt-1 text-sm text-muted-foreground">Choose a password to open your {data.organizationName} portal.</p>
            </div>
            <form onSubmit={submit} noValidate className="glass flex flex-col gap-4 rounded-2xl p-6">
              {formError ? (
                <p role="alert" className="flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
                  <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                  {formError}
                </p>
              ) : null}
              <Field label="You will sign in as">
                <Input className="h-10" readOnly tabIndex={-1} autoComplete="username" value={data.signInEmail} />
              </Field>
              <Field label="Password" required error={errors.password} hint="At least 10 characters. A few unrelated words works well.">
                <PasswordInput value={password} onChange={setPassword} show={show} onToggle={() => setShow((s) => !s)} autoFocus />
              </Field>
              <Field label="Repeat password" required error={errors.confirm}>
                <Input className="h-10" type={show ? "text" : "password"} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              </Field>
              <Button type="submit" size="lg" className="mt-1 h-10" disabled={busy}>
                {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {busy ? "Setting up…" : "Set password and continue"}
              </Button>
            </form>
          </>
        )}
      </motion.div>
    </main>
  );
}

function PasswordInput({ value, onChange, show, onToggle, autoFocus, ...fieldProps }: { value: string; onChange: (v: string) => void; show: boolean; onToggle: () => void; autoFocus?: boolean } & Record<string, unknown>) {
  return (
    <div className="relative">
      <Input className="h-10 pr-10" type={show ? "text" : "password"} autoComplete="new-password" autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} {...fieldProps} />
      <button type="button" onClick={onToggle} aria-label={show ? "Hide password" : "Show password"} aria-pressed={show} className="absolute top-0 right-0 flex size-10 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:text-foreground">
        {show ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
      </button>
    </div>
  );
}
