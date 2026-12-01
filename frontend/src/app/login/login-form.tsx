"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { motion } from "framer-motion";
import { CircleAlert, Eye, EyeOff, FlaskConical, Loader2, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useForm, type UseFormRegisterReturn } from "react-hook-form";
import { z } from "zod";
import { Logo } from "@/components/app/logo";
import { Field } from "@/components/shared/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, ApiError, errorMessage } from "@/lib/api";
import { DURATION, EASE } from "@/lib/motion";

const schema = z.object({
  email: z.email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
});
type Values = z.infer<typeof schema>;

// Shown only when a demo password is configured (development / demo deployments).
const DEMO_PASSWORD = process.env.NEXT_PUBLIC_DEMO_PASSWORD;
const DEMO_ACCOUNTS = [
  { label: "People Ops", name: "Ananya Krishnan", email: "ananya.krishnan@halcyon.example" },
  { label: "Admin", name: "Meera Nair", email: "meera.nair@halcyon.example" },
  { label: "Manager", name: "Vikram Desai", email: "vikram.desai@halcyon.example" },
  { label: "IT", name: "Karthik Iyer", email: "karthik.iyer@halcyon.example" },
  { label: "Security", name: "Nisha Verma", email: "nisha.verma@halcyon.example" },
  { label: "Payroll", name: "Gaurav Sinha", email: "gaurav.sinha@halcyon.example" },
  { label: "Employee", name: "Dev Malhotra", email: "dev.malhotra@halcyon.example" },
  { label: "New joiner", name: "Diya Banerjee", email: "diya.banerjee@halcyon.example" },
];

/** Only same-site paths are accepted as a destination after signing in. */
function nextPath(): string {
  const next = new URLSearchParams(window.location.search).get("next");
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/login") ? next : "/dashboard";
}

export function LoginForm() {
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // Set once the password is accepted for an account with two-step sign-in: nobody is signed in yet.
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { email: "", password: "" } });

  async function onSubmit(values: Values) {
    setFormError(null);
    try {
      const result = await api<{ twoFactorRequired?: boolean; challenge?: string }>("/auth/login", { method: "POST", body: values });
      if (result.twoFactorRequired && result.challenge) {
        setCode("");
        setChallenge(result.challenge);
        return;
      }
      // Full navigation so the app boots with the new session.
      window.location.assign(nextPath());
      // Keep the button in its loading state until the page changes.
      await new Promise(() => {});
    } catch (err) {
      setFormError(err instanceof ApiError && err.status === 429 ? "Too many attempts. Wait a minute and try again." : errorMessage(err));
    }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (code.trim().length < 6) return setFormError("Enter the six-digit code from your authenticator app.");
    setFormError(null);
    setVerifying(true);
    try {
      await api("/auth/login/verify", { method: "POST", body: { challenge, code } });
      window.location.assign(nextPath());
      await new Promise(() => {});
    } catch (err) {
      setVerifying(false);
      const message = err instanceof ApiError && err.status === 429 ? "Too many attempts. Wait a minute and try again." : errorMessage(err);
      setFormError(message);
      // The ticket is spent after too many tries or five minutes: back to the password.
      if (message.includes("expired")) setChallenge(null);
    }
  }

  function signInAsDemo(email: string) {
    setValue("email", email);
    setValue("password", DEMO_PASSWORD ?? "");
    void handleSubmit(onSubmit)();
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <motion.div
        initial={{ opacity: 0, y: 10, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: DURATION.page, ease: EASE }}
        className="w-full max-w-sm"
      >
        <div className="mb-8 flex flex-col items-center text-center">
          <Logo />
          <h1 className="mt-6 text-2xl font-semibold tracking-tight">{challenge ? "One more step" : "Welcome back"}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{challenge ? "Enter the code from your authenticator app." : "Sign in to your workspace."}</p>
        </div>

        {challenge ? (
          // Keyed so the code step is a fresh form: its inputs must not be mistaken for the password step's.
          <form key="code" onSubmit={verify} noValidate className="glass flex flex-col gap-4 rounded-2xl p-6">
            {formError ? (
              <p role="alert" className="flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                {formError}
              </p>
            ) : null}
            <Field label="Code" hint="Six digits from the app, or one of your recovery codes.">
              <Input autoFocus autoComplete="one-time-code" inputMode="text" maxLength={20} className="h-11 text-center text-lg tracking-[0.3em] tabular-nums" value={code} onChange={(e) => { setCode(e.target.value); setFormError(null); }} />
            </Field>
            <Button type="submit" size="lg" className="h-10" disabled={verifying}>
              {verifying ? <Loader2 className="animate-spin" aria-hidden /> : <ShieldCheck aria-hidden />}
              {verifying ? "Checking…" : "Verify and sign in"}
            </Button>
            <button type="button" className="text-sm text-muted-foreground underline-offset-4 hover:underline" onClick={() => { setChallenge(null); setFormError(null); }}>
              Use a different account
            </button>
          </form>
        ) : (
        <form key="password" onSubmit={handleSubmit(onSubmit)} noValidate className="glass flex flex-col gap-4 rounded-2xl p-6">
          {formError ? (
            <p role="alert" className="flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              {formError}
            </p>
          ) : null}
          <Field label="Work email" error={errors.email?.message}>
            <Input type="email" inputMode="email" autoComplete="username" autoFocus placeholder="you@company.com" className="h-10" {...register("email")} />
          </Field>
          <Field label="Password" error={errors.password?.message}>
            <PasswordInput show={showPassword} onToggle={() => setShowPassword((s) => !s)} registration={register("password")} />
          </Field>
          <Button type="submit" size="lg" className="mt-1 h-10" disabled={isSubmitting}>
            {isSubmitting ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {isSubmitting ? "Signing in…" : "Sign in"}
          </Button>
          <Link href="/forgot" className="text-center text-sm text-muted-foreground underline-offset-4 hover:underline">
            Forgot your password?
          </Link>
        </form>
        )}

        {DEMO_PASSWORD && !challenge ? (
          <section aria-labelledby="demo-heading" className="mt-6 rounded-2xl border border-dashed p-4">
            <h2 id="demo-heading" className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <FlaskConical className="size-3.5" aria-hidden />
              Demo accounts — fictional company, sample data
            </h2>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {DEMO_ACCOUNTS.map((a) => (
                <button
                  key={a.email}
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => signInAsDemo(a.email)}
                  className="flex min-h-11 flex-col items-start rounded-lg border bg-card/50 px-3 py-2 text-left transition-colors duration-150 hover:bg-accent disabled:opacity-50"
                >
                  <span className="text-xs font-semibold">{a.label}</span>
                  <span className="text-xs text-muted-foreground">{a.name}</span>
                </button>
              ))}
            </div>
          </section>
        ) : null}
      </motion.div>
    </main>
  );
}

/** Password input with a show/hide toggle. `fieldProps` (id, aria-*) come from Field and go on the input itself. */
function PasswordInput({
  show,
  onToggle,
  registration,
  ...fieldProps
}: { show: boolean; onToggle: () => void; registration: UseFormRegisterReturn } & Record<string, unknown>) {
  return (
    <div className="relative">
      <Input type={show ? "text" : "password"} autoComplete="current-password" className="h-10 pr-10" {...fieldProps} {...registration} />
      <button
        type="button"
        onClick={onToggle}
        aria-label={show ? "Hide password" : "Show password"}
        aria-pressed={show}
        className="absolute top-0 right-0 flex size-10 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:text-foreground"
      >
        {show ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
      </button>
    </div>
  );
}
