"use client";

import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { ArrowRight, BookOpen, ClipboardCheck, FileText, Laptop, Mail, PackageCheck, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { HandoverCard } from "@/components/responsibilities/handover";
import { Panel } from "@/components/shared/panel";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { EmptyState } from "@/components/shared/states";
import { DocumentList, UploadButton } from "@/components/transitions/documents";
import { TaskPrompts, TaskRow, useTaskActions } from "@/components/transitions/task-list";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { WORK_MODE } from "@/lib/employees";
import { formatDate } from "@/lib/format";
import { KNOWLEDGE_STATUS, type KnowledgeStatus } from "@/lib/knowledge";
import { INTERNAL_KIND } from "@/lib/labels";
import { fadeUp, staggerContainer } from "@/lib/motion";
import type { Responsibility } from "@/lib/responsibilities";
import type { CaseTask, DocumentRef } from "@/lib/transitions";
import { cn } from "@/lib/utils";

type PortalTask = Pick<CaseTask, "id" | "title" | "description" | "dueDate" | "status" | "isCritical" | "requiresEvidence" | "requiresApproval" | "approvalStatus" | "blockedReason" | "gate" | "waitingOn" | "documents" | "canAct">;
export interface TransitionData {
  transition: {
    id: string;
    type: "OFFBOARDING" | "INTERNAL";
    internalKind: string | null;
    targetDate: string;
    daysToTarget: number;
    manager: { fullName: string; jobTitle: string; email: string; avatarUrl: string | null } | null;
    changes: { field: string; from: string | null; to: string | null }[];
    tasks: PortalTask[];
    responsibilities: Responsibility[];
    toDocument: { id: string; name: string }[];
    knowledge: { id: string; title: string; status: KnowledgeStatus; successor: string | null; needsAttention: boolean; reviewNote: string | null }[];
    assets: { id: string; name: string; assetTag: string; category: string; status: "ASSIGNED" | "RETURNED" | "WRITTEN_OFF"; returnedAt: string | null }[];
    documents: DocumentRef[];
  } | null;
}

export const useMyTransition = () => useQuery({ queryKey: ["portal", "transition"], queryFn: () => api<TransitionData>("/portal/transition"), staleTime: 60_000 });

const chip = "inline-flex h-6 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap";
type Prompt = Parameters<typeof TaskPrompts>[0]["prompt"];

/** The employee's own move or departure: what to hand over, write down, return and do. */
export function TransitionView({ t }: { t: NonNullable<TransitionData["transition"]> }) {
  const actions = useTaskActions();
  const [prompt, setPrompt] = useState<Prompt>(null);
  const leaving = t.type === "OFFBOARDING";
  const days = t.daysToTarget;
  const tasks = t.tasks.map((x): CaseTask => ({ ...x, ownerRole: "EMPLOYEE", assignee: null, priority: "MEDIUM", completedAt: null, completedBy: null, dependsOn: [], canApprove: false, canEdit: false }));
  const open = tasks.filter((x) => x.status !== "COMPLETED" && x.status !== "SKIPPED");
  const outstanding = t.assets.filter((a) => a.status === "ASSIGNED");
  const handoversLeft = t.responsibilities.filter((r) => r.validationStatus !== "VALIDATED").length;
  const knowledgeLeft = t.toDocument.length + t.knowledge.filter((k) => k.needsAttention).length;
  const show = (field: string, v: string | null) => (v === null ? "Not set" : field === "Work arrangement" ? (WORK_MODE[v] ?? v) : v);
  const summary = [
    { label: "Tasks to do", value: open.length },
    { label: "Handovers to finish", value: handoversLeft },
    { label: "Knowledge to write up", value: knowledgeLeft },
    ...(leaving ? [{ label: "Items to return", value: outstanding.length }] : []),
  ];

  return (
    <motion.div variants={staggerContainer} initial="hidden" animate="show" className="mx-auto flex max-w-5xl flex-col gap-5">
      <motion.section variants={fadeUp} className="glass rounded-3xl p-6 sm:p-8">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-medium text-primary">{leaving ? "Your offboarding" : `Your move${t.internalKind ? ` · ${INTERNAL_KIND[t.internalKind] ?? ""}` : ""}`}</p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight text-balance">{leaving ? "Wrapping up well" : "Getting ready for your new role"}</h1>
            <p className="mt-2 max-w-xl text-sm text-muted-foreground">
              {leaving ? "Here is everything to hand over, write down and return before your last day, so nothing you know is lost and nothing follows you afterwards." : "Here is what changes, and what to hand over and complete before it takes effect."}
            </p>
          </div>
          <div className="shrink-0 rounded-2xl border bg-card/60 px-6 py-4 text-center">
            <p className="text-5xl leading-none font-semibold tracking-tight tabular-nums">{Math.max(days, 0)}</p>
            <p className="mt-1.5 text-sm text-muted-foreground">{days === 1 ? "day" : "days"} {leaving ? "until your last day" : "to go"}</p>
            <p className="mt-1 text-xs text-muted-foreground">{formatDate(t.targetDate)}</p>
          </div>
        </div>
        <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {summary.map((s) => (
            <div key={s.label} className="rounded-xl border bg-card/50 px-3 py-2.5">
              <dt className="text-xs text-muted-foreground">{s.label}</dt>
              <dd className={cn("text-xl font-semibold tabular-nums", s.value === 0 && "text-status-ready")}>{s.value === 0 ? "Done" : s.value}</dd>
            </div>
          ))}
        </dl>
      </motion.section>

      <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-3">
        <motion.div variants={fadeUp} className="flex flex-col gap-5 lg:col-span-2">
          {t.changes.length ? (
            <Panel title="What is changing" description={`Takes effect ${formatDate(t.targetDate)}, once the move is completed.`}>
              <dl className="flex flex-col">
                {t.changes.map((c) => (
                  <div key={c.field} className="grid grid-cols-[7.5rem_1fr] items-baseline gap-x-3 border-b py-2.5 text-sm last:border-0">
                    <dt className="text-xs text-muted-foreground">{c.field}</dt>
                    <dd className="flex flex-wrap items-center gap-x-2">
                      <span className="text-muted-foreground line-through">{show(c.field, c.from)}</span>
                      <ArrowRight className="size-3.5 text-muted-foreground" aria-label="becomes" />
                      <span className="font-semibold">{show(c.field, c.to)}</span>
                    </dd>
                  </div>
                ))}
              </dl>
            </Panel>
          ) : null}

          <Panel title="Your to-do list" description={tasks.length ? (open.length ? `${open.length} to do · ${tasks.length - open.length} done` : "All done — thank you") : undefined}>
            {tasks.length ? (
              <ul>{[...open, ...tasks.filter((x) => !open.includes(x))].map((x) => <TaskRow key={x.id} task={x} actions={actions} onPrompt={setPrompt} showOwner={false} />)}</ul>
            ) : (
              <EmptyState compact icon={ClipboardCheck} title="Nothing assigned to you" description="If something is needed from you, it appears here and you get a notification." />
            )}
            <TaskPrompts prompt={prompt} onClose={() => setPrompt(null)} actions={actions} />
          </Panel>

          <Panel title="Your handovers" description={t.responsibilities.length ? "Your manager decides who takes each one. Once it is planned, mark it handed over when you have walked them through it." : undefined}>
            {t.responsibilities.length ? (
              <ul className="flex flex-col gap-3">{t.responsibilities.map((r) => <HandoverCard key={r.id} r={r} />)}</ul>
            ) : (
              <p className="text-sm text-muted-foreground">No responsibilities are recorded for you. If you do own something others rely on, tell your manager so it can be handed over.</p>
            )}
          </Panel>

          <Panel
            title="Knowledge to capture"
            description="Write down what only you know. Whoever takes over confirms they can work from it."
            action={
              <Button size="sm" nativeButton={false} render={<Link href="/knowledge/new" />}>
                <Plus aria-hidden />
                Capture
              </Button>
            }
          >
            {t.toDocument.length ? (
              <div className="mb-4">
                <h3 className="text-xs font-semibold text-status-risk">Still to write up</h3>
                <ul className="mt-1.5 flex flex-col">
                  {t.toDocument.map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-3 border-b py-2 text-sm last:border-0">
                      <span className="min-w-0 truncate">{r.name}</span>
                      <Button size="sm" variant="outline" nativeButton={false} render={<Link href={`/knowledge/new?responsibility=${r.id}`} />}>
                        Write it up
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {t.knowledge.length ? (
              <ul className="flex flex-col">
                {t.knowledge.map((k) => (
                  <li key={k.id} className="relative flex flex-col gap-1.5 border-b py-2.5 last:border-0 sm:flex-row sm:items-center">
                    <div className="min-w-0 flex-1">
                      <Link href={`/knowledge/${k.id}`} className="block truncate text-sm font-medium after:absolute after:inset-0 hover:underline">{k.title}</Link>
                      <p className={cn("truncate text-xs", k.reviewNote ? "text-status-risk" : "text-muted-foreground")}>
                        {k.reviewNote ? `Question from your successor: ${k.reviewNote}` : k.needsAttention ? "Needs your review and approval" : `Successor: ${k.successor ?? "none chosen"}`}
                      </p>
                    </div>
                    <span className={cn(chip, "w-fit", KNOWLEDGE_STATUS[k.status].className)}>{KNOWLEDGE_STATUS[k.status].label}</span>
                  </li>
                ))}
              </ul>
            ) : t.toDocument.length ? null : (
              <p className="flex items-start gap-2 text-sm text-muted-foreground">
                <BookOpen className="mt-0.5 size-4 shrink-0" aria-hidden />
                Nothing captured yet. If there is anything only you know how to do, capture it.
              </p>
            )}
          </Panel>
        </motion.div>

        <motion.div variants={fadeUp} className="flex flex-col gap-5">
          {leaving ? (
            <Panel title="To return" description="IT confirms each item when they receive it.">
              {t.assets.length ? (
                <ul className="flex flex-col">
                  {t.assets.map((a) => (
                    <li key={a.id} className="flex items-center gap-2.5 border-b py-2.5 last:border-0">
                      {a.status === "ASSIGNED" ? <Laptop className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : <PackageCheck className="size-4 shrink-0 text-status-ready" aria-hidden />}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{a.name}</p>
                        <p className="text-xs text-muted-foreground">{a.category} · <span className="tabular-nums">{a.assetTag}</span></p>
                      </div>
                      <span className={cn(chip, a.status === "ASSIGNED" ? "bg-status-risk/12 text-status-risk" : "bg-status-ready/12 text-status-ready")}>{a.status === "ASSIGNED" ? "To return" : a.status === "RETURNED" ? "Returned" : "Written off"}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">Nothing is recorded as issued to you.</p>
              )}
            </Panel>
          ) : null}

          <Panel title="Your documents" description="Send anything People Operations has asked for. Only you and the people handling your case can open them." action={<UploadButton target={{ transitionCaseId: t.id }} label="Upload" />}>
            {t.documents.length ? (
              <DocumentList documents={t.documents} />
            ) : (
              <p className="flex items-start gap-2 text-sm text-muted-foreground">
                <FileText className="mt-0.5 size-4 shrink-0" aria-hidden />
                Nothing uploaded yet.
              </p>
            )}
          </Panel>

          {t.manager ? (
            <Panel title="Questions?">
              <div className="flex items-center gap-3">
                <PersonAvatar name={t.manager.fullName} src={t.manager.avatarUrl} size="lg" />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{t.manager.fullName}</p>
                  <p className="truncate text-xs text-muted-foreground">{t.manager.jobTitle}</p>
                  <a href={`mailto:${t.manager.email}`} className="flex items-center gap-1 truncate text-xs text-primary hover:underline">
                    <Mail className="size-3 shrink-0" aria-hidden />
                    {t.manager.email}
                  </a>
                </div>
              </div>
            </Panel>
          ) : null}
        </motion.div>
      </div>
    </motion.div>
  );
}
