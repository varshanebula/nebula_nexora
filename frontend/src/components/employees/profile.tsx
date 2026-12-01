"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Briefcase,
  Building2,
  CalendarDays,
  FileText,
  Fingerprint,
  History,
  KeyRound,
  ListChecks,
  Loader2,
  Mail,
  MapPin,
  Pencil,
  Trash2,
  UserRoundX,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Panel } from "@/components/shared/panel";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { ReadinessBadge } from "@/components/shared/readiness";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, ApiError, errorMessage } from "@/lib/api";
import { EMPLOYMENT_TYPE, useEmployee, WORK_MODE, type EmployeeProfile as Profile } from "@/lib/employees";
import { formatDate, relativeDay, timeAgo, titleCase } from "@/lib/format";
import { INTERNAL_KIND, TRANSITION } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { DetailsSection } from "@/components/details/details-section";
import { AccessAssetsTab } from "./access-tab";
import { InviteButton } from "./invite";
import { EmploymentStatusBadge } from "./status-badge";

const PRIORITY_TONE: Record<string, string> = {
  CRITICAL: "bg-status-blocked/12 text-status-blocked",
  HIGH: "bg-status-risk/12 text-status-risk",
  MEDIUM: "bg-muted text-muted-foreground",
  LOW: "bg-muted text-muted-foreground",
};
const CASE_STATUS: Record<string, string> = { DRAFT: "Draft", PENDING_APPROVAL: "Awaiting approval", ACTIVE: "Active", COMPLETED: "Completed", CANCELLED: "Cancelled" };
const KNOWLEDGE_STATUS: Record<string, { label: string; verified?: boolean }> = {
  CAPTURED: { label: "Captured" },
  STRUCTURED: { label: "Structured" },
  OWNER_APPROVED: { label: "Owner approved" },
  SUCCESSOR_VALIDATED: { label: "Successor validated" },
  VERIFIED: { label: "Verified", verified: true },
};
const chip = "inline-flex h-6 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap";

const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1_048_576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1_048_576).toFixed(1)} MB`);

export function EmployeeProfile() {
  const { id } = useParams<{ id: string }>();
  const { data: e, error, isPending, refetch } = useEmployee(id);

  if (isPending) {
    return (
      <div className="flex flex-col gap-5" aria-busy aria-label="Loading employee">
        <Skeleton className="h-40 rounded-2xl" />
        <Skeleton className="h-10 w-full max-w-xl rounded-lg" />
        <Skeleton className="h-80 rounded-2xl" />
      </div>
    );
  }
  if (error) {
    const missing = error instanceof ApiError && error.status === 404;
    return (
      <div className="panel">
        {missing ? (
          <EmptyState
            icon={UserRoundX}
            title="Employee not found"
            description="This record doesn't exist, or you don't have access to it."
            action={
              <Button variant="outline" nativeButton={false} render={<Link href="/employees" />}>
                <ArrowLeft aria-hidden />
                Back to employees
              </Button>
            }
          />
        ) : (
          <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
        )}
      </div>
    );
  }

  const tabs = [
    { value: "overview", label: "Overview", icon: Briefcase },
    { value: "responsibilities", label: "Responsibilities", icon: ListChecks, count: e.responsibilities.length },
    { value: "transitions", label: "Transitions", icon: History, count: e.transitions.length },
    { value: "knowledge", label: "Knowledge", icon: BookOpen, count: e.knowledgeOwned.length },
    ...(e.canSeeDetails ? [{ value: "details", label: "Personal details", icon: Fingerprint }] : []),
    { value: "access", label: "Access & assets", icon: KeyRound },
    { value: "documents", label: "Documents", icon: FileText, count: e.documents.length },
    { value: "activity", label: "Activity", icon: Activity },
  ];

  return (
    <div className="flex flex-col gap-5">
      <Link href="/employees" className="flex w-fit items-center gap-1.5 rounded-md text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden />
        Employees
      </Link>

      <ProfileHeader e={e} />

      <Tabs defaultValue="overview" className="gap-5">
        {/* Scrolls sideways on narrow screens instead of wrapping or overflowing the page. */}
        <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <TabsList variant="line" className="h-10 gap-1 border-b">
            {tabs.map((t) => (
              <TabsTrigger key={t.value} value={t.value} className="h-10 flex-none rounded-none px-3 data-active:text-foreground data-active:shadow-[inset_0_-2px_0_var(--primary)]! pointer-coarse:h-11">
                <t.icon aria-hidden />
                {t.label}
                {t.count ? <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground tabular-nums">{t.count}</span> : null}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="overview"><Overview e={e} /></TabsContent>
        <TabsContent value="responsibilities"><Responsibilities e={e} /></TabsContent>
        <TabsContent value="transitions"><Transitions e={e} /></TabsContent>
        <TabsContent value="knowledge"><Knowledge e={e} /></TabsContent>
        {e.canSeeDetails ? <TabsContent value="details"><DetailsSection employeeId={e.id} mode="staff" /></TabsContent> : null}
        <TabsContent value="access"><AccessAssetsTab employeeId={e.id} name={e.fullName} /></TabsContent>
        <TabsContent value="documents"><Documents e={e} /></TabsContent>
        <TabsContent value="activity"><ActivityTab e={e} /></TabsContent>
      </Tabs>
    </div>
  );
}

function ProfileHeader({ e }: { e: Profile }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const facts = [
    { icon: Building2, text: e.department?.name ?? "No department" },
    { icon: MapPin, text: `${e.location} · ${WORK_MODE[e.workMode]}` },
    { icon: CalendarDays, text: `${e.status === "PRE_JOINING" ? "Joins" : "Joined"} ${formatDate(e.joiningDate)}` },
    { icon: Mail, text: e.email, href: `mailto:${e.email}` },
  ];
  return (
    <section className="panel flex flex-col gap-5 p-5 sm:flex-row sm:items-start">
      <PersonAvatar name={e.fullName} src={e.avatarUrl} size="lg" className="size-16 [&_[data-slot=avatar-fallback]]:text-lg" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <h1 className="text-2xl font-semibold tracking-tight">{e.fullName}</h1>
          <EmploymentStatusBadge status={e.status} />
          {e.isDemo ? <span className={cn(chip, "border border-status-risk/30 text-status-risk")}>Demo record</span> : null}
        </div>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {e.jobTitle} · <span className="tabular-nums">{e.employeeCode}</span>
        </p>
        <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-muted-foreground">
          {facts.map((f) => (
            <li key={f.text} className="flex min-w-0 items-center gap-1.5">
              <f.icon className="size-4 shrink-0" aria-hidden />
              {f.href ? (
                <a href={f.href} className="truncate hover:text-foreground hover:underline">
                  {f.text}
                </a>
              ) : (
                <span className="truncate">{f.text}</span>
              )}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-muted-foreground">
          {e.hasLogin ? "Has a portal login" : e.inviteExpiresAt ? `Invited — link expires ${formatDate(e.inviteExpiresAt)}` : "No portal login yet"}
          {e.personalEmail ? ` · personal email ${e.personalEmail}` : ""}
        </p>
        {e.status === "ON_NOTICE" && e.lastWorkingDay ? (
          <p className="mt-3 text-sm font-medium text-status-risk">
            Last working day {formatDate(e.lastWorkingDay)} ({relativeDay(e.lastWorkingDay)})
          </p>
        ) : null}
      </div>
      {e.canEdit || e.canDelete || e.canInvite ? (
        <div className="flex shrink-0 flex-wrap gap-2">
          {e.canInvite ? <InviteButton employeeId={e.id} name={e.fullName} pending={!!e.inviteExpiresAt} /> : null}
          {e.canEdit ? (
            <Button variant="outline" size="lg" nativeButton={false} render={<Link href={`/employees/${e.id}/edit`} />}>
              <Pencil aria-hidden />
              Edit
            </Button>
          ) : null}
          {e.canDelete ? (
            <Button variant="destructive" size="lg" onClick={() => setConfirmDelete(true)}>
              <Trash2 aria-hidden />
              Delete
            </Button>
          ) : null}
        </div>
      ) : null}
      <DeleteDialog e={e} open={confirmDelete} onClose={() => setConfirmDelete(false)} />
    </section>
  );
}

function DeleteDialog({ e, open, onClose }: { e: Profile; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const [blocked, setBlocked] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: () => api(`/employees/${e.id}`, { method: "DELETE" }),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: ["employees", "detail", e.id] });
      await qc.invalidateQueries({ queryKey: ["employees", "list"] });
      toast.success(`${e.fullName}'s record was deleted.`);
      router.push("/employees");
    },
    // A 409 explains why the record must be kept; show it in the dialog rather than a passing toast.
    onError: (err) => (err instanceof ApiError && err.status === 409 ? setBlocked(err.message) : toast.error(errorMessage(err))),
  });
  const close = () => {
    if (remove.isPending) return;
    setBlocked(null);
    onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="glass sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{blocked ? "This record can't be deleted" : `Delete ${e.fullName}?`}</DialogTitle>
          <DialogDescription>
            {blocked ?? "This permanently removes the employee record and cannot be undone. Only delete records created by mistake — for people who have left, set their status to Departed instead."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={remove.isPending} onClick={close}>
            {blocked ? "Close" : "Cancel"}
          </Button>
          {blocked ? null : (
            <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
              {remove.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Trash2 aria-hidden />}
              Delete record
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PersonLink({ p, sub }: { p: { id: string; fullName: string; avatarUrl?: string | null }; sub?: React.ReactNode }) {
  return (
    <div className="relative flex items-center gap-3 rounded-lg py-1.5">
      <PersonAvatar name={p.fullName} src={p.avatarUrl} />
      <div className="min-w-0">
        <Link href={`/employees/${p.id}`} className="block truncate text-sm font-medium after:absolute after:inset-0 hover:underline">
          {p.fullName}
        </Link>
        {sub ? <p className="truncate text-xs text-muted-foreground">{sub}</p> : null}
      </div>
    </div>
  );
}

function Overview({ e }: { e: Profile }) {
  const details: [string, React.ReactNode][] = [
    ["Job title", e.jobTitle],
    ["Role", e.role ? `${e.role.title}${e.role.level ? ` (${e.role.level})` : ""}` : "Not assigned"],
    ["Department", e.department?.name ?? "Not assigned"],
    ["Employment type", EMPLOYMENT_TYPE[e.employmentType]],
    ["Work mode", WORK_MODE[e.workMode]],
    ["Location", e.location],
  ];
  const requirementGroups = (["ACCESS", "EQUIPMENT", "TRAINING"] as const).map((kind) => ({ kind, items: e.role?.requirements.filter((r) => r.kind === kind) ?? [] }));
  return (
    <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-3">
      <Panel title="Current role" className="lg:col-span-2">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
          {details.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-0.5 text-sm font-medium">{value}</dd>
            </div>
          ))}
        </dl>
        <h3 className="mt-6 text-xs text-muted-foreground">Skills</h3>
        {e.skills.length ? (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {e.skills.map((s) => (
              <li key={s} className={cn(chip, "bg-muted")}>
                {s}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground">No skills recorded.</p>
        )}
      </Panel>

      <Panel title="Reporting line">
        <h3 className="text-xs text-muted-foreground">Manager</h3>
        {e.manager ? <PersonLink p={e.manager} sub={e.manager.jobTitle} /> : <p className="mt-1 text-sm text-muted-foreground">No manager assigned.</p>}
        <h3 className="mt-4 text-xs text-muted-foreground">Direct reports{e.reports.length ? ` (${e.reports.length})` : ""}</h3>
        {e.reports.length ? (
          <ul className="mt-1">
            {e.reports.map((r) => (
              <li key={r.id}>
                <PersonLink p={r} sub={r.jobTitle} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground">No direct reports.</p>
        )}
      </Panel>

      <Panel title="Role requirements" description={e.role ? `What a ${e.role.title} needs to be ready to work` : undefined} className="lg:col-span-3">
        {e.role ? (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
            {requirementGroups.map((g) => (
              <div key={g.kind}>
                <h3 className="text-xs text-muted-foreground">{titleCase(g.kind)}</h3>
                {g.items.length ? (
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {g.items.map((r) => (
                      <li key={r.name} className={cn(chip, "bg-muted")}>
                        {r.name}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1 text-sm text-muted-foreground">None defined.</p>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No role is assigned, so access, equipment and training requirements are unknown.</p>
        )}
      </Panel>
    </div>
  );
}

function Responsibilities({ e }: { e: Profile }) {
  if (!e.responsibilities.length) {
    return <div className="panel"><EmptyState icon={ListChecks} title="No responsibilities recorded" description={`Responsibilities owned by ${e.fullName} will be listed here, with their successors.`} /></div>;
  }
  return (
    <ul className="grid grid-cols-1 gap-4 *:min-w-0 lg:grid-cols-2">
      {e.responsibilities.map((r) => (
        <li key={r.id} className="panel p-5">
          <div className="flex items-start justify-between gap-3">
            <h3 className="text-sm font-semibold">{r.name}</h3>
            <span className={cn(chip, PRIORITY_TONE[r.priority])}>{titleCase(r.priority)}</span>
          </div>
          {r.description ? <p className="mt-1 text-sm text-muted-foreground">{r.description}</p> : null}
          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">Frequency</dt>
              <dd className="mt-0.5">{titleCase(r.frequency)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Successor</dt>
              <dd className="mt-0.5">
                {r.proposedSuccessor ? (
                  <Link href={`/employees/${r.proposedSuccessor.id}`} className="font-medium hover:underline">
                    {r.proposedSuccessor.fullName}
                  </Link>
                ) : (
                  <span className="font-medium text-status-risk">None assigned</span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Systems</dt>
              <dd className="mt-0.5">{r.associatedSystems.join(", ") || <span className="text-muted-foreground">Not recorded</span>}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Projects</dt>
              <dd className="mt-0.5">{r.associatedProjects.join(", ") || <span className="text-muted-foreground">Not recorded</span>}</dd>
            </div>
          </dl>
          <p className="mt-4 flex flex-wrap gap-1.5">
            <span className={cn(chip, "bg-muted text-muted-foreground")}>Handover: {titleCase(r.handoverStatus).toLowerCase()}</span>
            {r.needsDocumentation ? <span className={cn(chip, "bg-status-risk/12 text-status-risk")}>Needs documentation</span> : null}
          </p>
        </li>
      ))}
    </ul>
  );
}

function Transitions({ e }: { e: Profile }) {
  if (!e.transitions.length) {
    return <div className="panel"><EmptyState icon={History} title="No transitions yet" description={`Onboarding, internal moves and offboarding for ${e.fullName} are kept here as a permanent history.`} /></div>;
  }
  return (
    <ol className="flex flex-col gap-4">
      {e.transitions.map((t) => {
        const meta = TRANSITION[t.type];
        const kind = t.type === "INTERNAL" && t.internalKind ? INTERNAL_KIND[t.internalKind] : t.type === "OFFBOARDING" && t.departureType ? `Offboarding · ${titleCase(t.departureType)}` : meta.label;
        const moved = t.fromJobTitle && t.toJobTitle && (t.fromJobTitle !== t.toJobTitle || t.fromDepartment !== t.toDepartment);
        return (
          <li key={t.id} className="panel flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
              <meta.icon className="size-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold">{kind}</h3>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {meta.milestone} {formatDate(t.targetDate)} · started {formatDate(t.createdAt)}
              </p>
              {moved ? (
                <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm">
                  <span>{t.fromJobTitle}{t.fromDepartment ? `, ${t.fromDepartment}` : ""}</span>
                  <ArrowRight className="size-3.5 text-muted-foreground" aria-label="to" />
                  <span className="font-medium">{t.toJobTitle}{t.toDepartment ? `, ${t.toDepartment}` : ""}</span>
                </p>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
              <span className="text-xs text-muted-foreground tabular-nums">
                {t.completedTasks}/{t.totalTasks} tasks
              </span>
              {t.readiness ? (
                <>
                  <span className="text-xs font-semibold tabular-nums">{t.readiness.score}%</span>
                  <ReadinessBadge status={t.readiness.status} />
                </>
              ) : (
                <span className={cn(chip, t.status === "COMPLETED" ? "bg-status-ready/12 text-status-ready" : "bg-muted text-muted-foreground")}>{CASE_STATUS[t.status]}</span>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Knowledge({ e }: { e: Profile }) {
  if (!e.knowledgeOwned.length) {
    return <div className="panel"><EmptyState icon={BookOpen} title="No knowledge captured" description={`Procedures, runbooks and context that ${e.fullName} holds will appear here once captured.`} /></div>;
  }
  return (
    <div className="panel">
      <ul>
        {e.knowledgeOwned.map((k) => {
          const status = KNOWLEDGE_STATUS[k.status] ?? { label: titleCase(k.status) };
          return (
            <li key={k.id} className="flex flex-col gap-2 border-b px-5 py-4 last:border-0 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-medium">
                  <Link href={`/knowledge/${k.id}`} className="hover:underline">
                    {k.title}
                  </Link>
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {titleCase(k.type)} · updated {timeAgo(k.updatedAt)} · successor: {k.successor ? k.successor.fullName : "none assigned"}
                </p>
              </div>
              <span className={cn(chip, status.verified ? "bg-status-ready/12 text-status-ready" : "bg-status-risk/12 text-status-risk")}>
                {status.label}
                {status.verified ? "" : " · not verified"}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Documents({ e }: { e: Profile }) {
  if (!e.documents.length) {
    return <div className="panel"><EmptyState icon={FileText} title="No documents" description={`Files attached to ${e.fullName}'s tasks and transitions are stored privately and listed here.`} /></div>;
  }
  return (
    <div className="panel">
      <ul>
        {e.documents.map((d) => (
          <li key={d.id} className="flex items-center gap-3 border-b px-5 py-3 last:border-0">
            <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{d.name}</p>
              <p className="text-xs text-muted-foreground">
                {formatBytes(d.sizeBytes)} · uploaded {timeAgo(d.createdAt)}
                {d.uploadedBy ? ` by ${d.uploadedBy.name}` : ""}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ActivityTab({ e }: { e: Profile }) {
  if (!e.activity.length) {
    return <div className="panel"><EmptyState icon={Activity} title="No activity recorded" description="Every change to this employee's profile and transitions is logged here." /></div>;
  }
  return (
    <Panel>
      <ul>
        {e.activity.map((a) => (
          <li key={a.id} className="flex items-start gap-3 py-2.5 not-last:border-b">
            <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary/70" aria-hidden />
            <p className="min-w-0 flex-1 text-sm">{a.summary}</p>
            <time dateTime={a.createdAt} className="shrink-0 text-xs text-muted-foreground">
              {timeAgo(a.createdAt)}
            </time>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
