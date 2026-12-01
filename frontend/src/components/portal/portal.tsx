"use client";

import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { BookOpen, CalendarClock, ChevronDown, CircleCheck, ClipboardCheck, FileText, GraduationCap, HelpCircle, Laptop, Mail, PartyPopper, ScrollText, Sparkles } from "lucide-react";
import { useState } from "react";
import { DetailsSection } from "@/components/details/details-section";
import { Panel } from "@/components/shared/panel";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Skeleton } from "@/components/ui/skeleton";
import { DocumentList, UploadButton } from "@/components/transitions/documents";
import { TaskPrompts, TaskRow, useTaskActions } from "@/components/transitions/task-list";
import { api, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { WORK_MODE } from "@/lib/employees";
import { formatDate } from "@/lib/format";
import { DURATION, EASE, fadeUp, staggerContainer } from "@/lib/motion";
import type { CaseTask, DocumentRef } from "@/lib/transitions";

interface Contact {
  fullName: string;
  jobTitle: string;
  email: string;
  avatarUrl: string | null;
}
type PortalTask = Pick<CaseTask, "id" | "title" | "description" | "dueDate" | "status" | "isCritical" | "requiresEvidence" | "requiresApproval" | "approvalStatus" | "blockedReason" | "gate" | "waitingOn" | "documents" | "canAct">;

interface PortalData {
  organizationName?: string;
  content?: { intro: string; welcomeGuide: string[]; policies: { title: string; summary: string }[]; faqs: { question: string; answer: string }[] };
  onboarding: {
    id: string;
    status: "ACTIVE" | "COMPLETED";
    joiningDate: string;
    daysToJoining: number;
    employee: { fullName: string; jobTitle: string; location: string; workMode: string; department: string | null; manager: Contact | null };
    mentor: Contact | null;
    firstDayPlan: { time: string; title: string }[];
    requirements: { kind: "EQUIPMENT" | "TRAINING"; name: string }[];
    preparation: { total: number; completed: number; ready: boolean };
    tasks: PortalTask[];
    documents: DocumentRef[];
  } | null;
}

type Prompt = Parameters<typeof TaskPrompts>[0]["prompt"];

function ContactCard({ label, person, fallback }: { label: string; person: Contact | null; fallback: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      {person ? (
        <div className="mt-1.5 flex items-center gap-3">
          <PersonAvatar name={person.fullName} src={person.avatarUrl} size="lg" />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{person.fullName}</p>
            <p className="truncate text-xs text-muted-foreground">{person.jobTitle}</p>
            <a href={`mailto:${person.email}`} className="flex items-center gap-1 truncate text-xs text-primary hover:underline">
              <Mail className="size-3 shrink-0" aria-hidden />
              {person.email}
            </a>
          </div>
        </div>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">{fallback}</p>
      )}
    </div>
  );
}

function Faq({ question, answer }: { question: string; answer: string }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="border-b last:border-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-11 w-full items-center justify-between gap-3 py-2.5 text-left text-sm font-medium">
        {question}
        <ChevronDown className={`size-4 shrink-0 text-muted-foreground transition-transform duration-200 ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open ? <p className="pb-3 text-sm text-muted-foreground">{answer}</p> : null}
    </li>
  );
}

export function EmployeePortal({ quietWhenEmpty }: { quietWhenEmpty?: boolean }) {
  const me = useMe();
  const actions = useTaskActions();
  const [prompt, setPrompt] = useState<Prompt>(null);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ["portal"], queryFn: () => api<PortalData>("/portal") });

  if (isPending) {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-5" aria-busy aria-label="Loading your onboarding">
        <Skeleton className="h-48 rounded-2xl" />
        <Skeleton className="h-72 rounded-2xl" />
      </div>
    );
  }
  if (error) return <div className="panel mx-auto max-w-5xl"><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></div>;
  const o = data.onboarding;
  if (!o) {
    if (quietWhenEmpty) return null;
    return (
      <div className="panel mx-auto max-w-5xl">
        <EmptyState icon={Sparkles} title="Nothing for you here right now" description="When you are joining, moving roles or leaving, your tasks, handovers and documents appear here." />
      </div>
    );
  }

  const content = data.content!;
  const firstName = (me.data?.user.name ?? o.employee.fullName).split(" ")[0];
  const days = o.daysToJoining;
  const tasks = o.tasks.map((t): CaseTask => ({ ...t, ownerRole: "EMPLOYEE", assignee: null, priority: "MEDIUM", completedAt: null, completedBy: null, dependsOn: [], canApprove: false, canEdit: false }));
  const open = tasks.filter((t) => t.status !== "COMPLETED" && t.status !== "SKIPPED");
  const done = tasks.length - open.length;
  const pct = o.preparation.total ? Math.round((o.preparation.completed / o.preparation.total) * 100) : 0;
  const equipment = o.requirements.filter((r) => r.kind === "EQUIPMENT");
  const training = o.requirements.filter((r) => r.kind === "TRAINING");

  return (
    <motion.div variants={staggerContainer} initial="hidden" animate="show" className="mx-auto flex max-w-5xl flex-col gap-5">
      {/* Welcome */}
      <motion.section variants={fadeUp} className="glass relative overflow-hidden rounded-3xl p-6 sm:p-8">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-medium text-primary">{data.organizationName}</p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight text-balance">{days > 0 ? `Welcome, ${firstName}` : `Welcome aboard, ${firstName}`}</h1>
            <p className="mt-2 max-w-xl text-sm text-muted-foreground">
              You&apos;re joining as {o.employee.jobTitle}
              {o.employee.department ? ` in ${o.employee.department}` : ""}, based in {o.employee.location} ({WORK_MODE[o.employee.workMode]?.toLowerCase()}).
            </p>
          </div>
          <div className="shrink-0 rounded-2xl border bg-card/60 px-6 py-4 text-center">
            {days > 0 ? (
              <>
                <p className="text-5xl leading-none font-semibold tracking-tight tabular-nums">{days}</p>
                <p className="mt-1.5 text-sm text-muted-foreground">day{days === 1 ? "" : "s"} to go</p>
              </>
            ) : (
              <>
                <PartyPopper className="mx-auto size-9 text-primary" aria-hidden />
                <p className="mt-1.5 text-sm font-medium">{days === 0 ? "Today is your first day" : "You've joined"}</p>
              </>
            )}
            <p className="mt-1 text-xs text-muted-foreground">{formatDate(o.joiningDate)}</p>
          </div>
        </div>
        <div className="mt-6">
          <div className="mb-1.5 flex items-baseline justify-between text-xs">
            <span className="text-muted-foreground">{o.preparation.ready ? "Everything essential is ready for you" : "We're getting things ready for you"}</span>
            <span className="font-semibold tabular-nums">
              {o.preparation.completed} of {o.preparation.total} steps
            </span>
          </div>
          <div role="progressbar" aria-label="Onboarding preparation" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-2 overflow-hidden rounded-full bg-muted">
            <motion.div className="h-full origin-left rounded-full bg-primary" initial={{ scaleX: 0 }} animate={{ scaleX: pct / 100 }} transition={{ duration: DURATION.page * 2.5, ease: EASE }} />
          </div>
        </div>
      </motion.section>

      <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-3">
        <motion.div variants={fadeUp} className="flex flex-col gap-5 lg:col-span-2">
          {me.data?.user.employeeId ? <DetailsSection employeeId={me.data.user.employeeId} mode="self" /> : null}
          <Panel title="Your to-do list" description={tasks.length ? (open.length ? `${open.length} to do · ${done} done` : "All done — thank you") : undefined}>
            {tasks.length === 0 ? (
              <EmptyState compact icon={ClipboardCheck} title="Nothing for you to do yet" description="If we need anything from you, it will show up here and you'll get a notification." />
            ) : (
              <ul>
                {/* Open tasks first, so what needs doing is at the top. */}
                {[...open, ...tasks.filter((t) => !open.includes(t))].map((t) => (
                  <TaskRow key={t.id} task={t} actions={actions} onPrompt={setPrompt} showOwner={false} />
                ))}
              </ul>
            )}
            <TaskPrompts prompt={prompt} onClose={() => setPrompt(null)} actions={actions} />
          </Panel>

          {content.intro || content.welcomeGuide.length ? (
            <Panel title={`About ${data.organizationName}`}>
              {content.intro ? <p className="text-sm text-muted-foreground">{content.intro}</p> : null}
              {content.welcomeGuide.length ? (
                <>
                  <h3 className="mt-4 mb-2 flex items-center gap-1.5 text-xs font-semibold">
                    <BookOpen className="size-3.5" aria-hidden />
                    Welcome guide
                  </h3>
                  <ul className="flex flex-col gap-2">
                    {content.welcomeGuide.map((line) => (
                      <li key={line} className="flex items-start gap-2.5 text-sm">
                        <CircleCheck className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                        {line}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </Panel>
          ) : null}

          <Panel title="Policies" description="The essentials. Your manager can point you to the full documents.">
            {content.policies.length ? (
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {content.policies.map((p) => (
                  <li key={p.title} className="rounded-xl border bg-muted/40 p-3">
                    <p className="flex items-center gap-1.5 text-sm font-medium">
                      <ScrollText className="size-4 text-muted-foreground" aria-hidden />
                      {p.title}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">{p.summary}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No policies have been published yet.</p>
            )}
          </Panel>

          <Panel title="Questions people often ask">
            {content.faqs.length ? (
              <ul>{content.faqs.map((f) => <Faq key={f.question} {...f} />)}</ul>
            ) : (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <HelpCircle className="size-4" aria-hidden />
                Nothing here yet. Ask your manager or mentor.
              </p>
            )}
          </Panel>
        </motion.div>

        <motion.div variants={fadeUp} className="flex flex-col gap-5">
          <Panel title="Your first day" description={formatDate(o.joiningDate)}>
            {o.firstDayPlan.length ? (
              <ol className="relative flex flex-col gap-3 before:absolute before:top-1.5 before:bottom-1.5 before:left-[0.3125rem] before:w-px before:bg-border">
                {o.firstDayPlan.map((r) => (
                  <li key={r.time + r.title} className="relative flex gap-3 pl-5 text-sm">
                    <span className="absolute top-1.5 left-0 size-[0.6875rem] rounded-full border-2 border-primary bg-card" aria-hidden />
                    <span className="w-11 shrink-0 font-medium tabular-nums">{r.time}</span>
                    <span className="text-muted-foreground">{r.title}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="flex items-start gap-2 text-sm text-muted-foreground">
                <CalendarClock className="mt-0.5 size-4 shrink-0" aria-hidden />
                Your manager will share the schedule before you start.
              </p>
            )}
          </Panel>

          <Panel title="Your people">
            <div className="flex flex-col gap-4">
              <ContactCard label="Manager" person={o.employee.manager} fallback="To be confirmed" />
              <ContactCard label="Mentor" person={o.mentor} fallback="Your manager will introduce your mentor." />
            </div>
          </Panel>

          {equipment.length || training.length ? (
            <Panel title="What to expect">
              {equipment.length ? (
                <>
                  <h3 className="flex items-center gap-1.5 text-xs text-muted-foreground"><Laptop className="size-3.5" aria-hidden />Equipment you&apos;ll receive</h3>
                  <ul className="mt-1.5 mb-4 flex flex-wrap gap-1.5">{equipment.map((r) => <li key={r.name} className="inline-flex h-6 items-center rounded-full bg-muted px-2 text-xs font-medium">{r.name}</li>)}</ul>
                </>
              ) : null}
              {training.length ? (
                <>
                  <h3 className="flex items-center gap-1.5 text-xs text-muted-foreground"><GraduationCap className="size-3.5" aria-hidden />Training in your first weeks</h3>
                  <ul className="mt-1.5 flex flex-wrap gap-1.5">{training.map((r) => <li key={r.name} className="inline-flex h-6 items-center rounded-full bg-muted px-2 text-xs font-medium">{r.name}</li>)}</ul>
                </>
              ) : null}
            </Panel>
          ) : null}

          <Panel title="Your documents" description="Files you've uploaded. Only you and People Operations can open them." action={o.status === "ACTIVE" ? <UploadButton target={{ transitionCaseId: o.id }} label="Upload" /> : undefined}>
            {o.documents.length ? (
              <DocumentList documents={o.documents} />
            ) : (
              <p className="flex items-start gap-2 text-sm text-muted-foreground">
                <FileText className="mt-0.5 size-4 shrink-0" aria-hidden />
                Nothing uploaded yet. Proof for your details goes on each detail above; anything else People Operations asks for can be uploaded here.
              </p>
            )}
          </Panel>
        </motion.div>
      </div>
    </motion.div>
  );
}
