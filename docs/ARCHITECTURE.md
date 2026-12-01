# NEXORA — Architecture, data model, roadmap and design system

NEXORA manages employee transitions (joining, moving, leaving) by **readiness, dependencies, risk and knowledge continuity**, not by checklist completion.

## 1. Architecture

A modular monolith: one frontend, one backend, one database.

```
Browser ──▶ Next.js (frontend, :3000) ──/api/* rewrite──▶ Fastify API (:4000) ──▶ PostgreSQL
                                                              │
                                                              ├─▶ AI provider   (Phase 7, optional)
                                                              ├─▶ File storage  (local driver now; S3-compatible in Phase 8)
                                                              └─▶ Email         (provider interface; `none` or `log` today)
```

| Layer | Choice | Notes |
|---|---|---|
| Frontend | Next.js 16 (App Router), TypeScript, Tailwind v4, shadcn/ui (Base UI), Framer Motion, TanStack Query, React Hook Form + Zod | Pages are client-rendered against the API; no database access from the frontend |
| Backend | Node.js, Fastify 5, TypeScript, Zod | REST under `/api`, one deployable process |
| Database | PostgreSQL 16, Prisma 6 | Migrations in `backend/prisma/migrations` |
| Not used | Redis, Kafka, Kubernetes, Temporal, microservices | No requirement yet |

### Key decisions

- **The browser only talks to the frontend origin.** Next.js rewrites `/api/*` to the backend, so the session cookie is first-party and there is no CORS surface.
- **Sessions, not JWTs.** An opaque random token lives in an `httpOnly`, `SameSite=Lax` cookie; only its SHA-256 hash is stored (`Session` table), so sessions can be revoked and a database leak does not expose usable tokens. Passwords use scrypt with a per-password salt.
- **CSRF** is covered by `SameSite=Lax`, JSON-only request bodies, and an `Origin` check on every state-changing request.
- **Two layers of authorisation, both server-side.**
  - *Capabilities* (`shared/permissions.ts`): what a role may do at all, e.g. `employees:create`.
  - *Record scope* (`shared/scope.ts`): which employees and cases a user may see. HR and admins see the organisation; everyone else sees themselves, their reporting line (direct and indirect), and employees whose transition they hold a task on. Out-of-scope records return 404, so their existence is not revealed.
  - *Drafts are private.* A transition that is a draft or awaiting approval is visible only to org-wide roles and the employee's reporting line. The person it is about, and task owners, see it once it is active — a departure is never visible to its subject while it is being prepared. Activity feeds and responsibility views follow the same rule.
- **Readiness is deterministic** (`modules/readiness/engine.ts`): a pure function with unit tests. AI may later explain a result but never produces one.
- **Readiness is computed on read**, not stored, because it depends on today's date (deadline proximity, overdue).
- **Multi-tenant by column.** Every tenant-owned table has `organizationId` and every query filters on it.
- **Audit trail** (`ActivityLog`) is append-only and written in the same transaction as the change. Summaries never contain sensitive field values.
- **Demo data is labelled.** The seeded organisation and its records carry `isDemo`; the UI shows a "Demo data" marker.

### Backend layout

```
backend/src
├── app.ts, server.ts, config.ts
├── shared/        db, auth (sessions, passwords, guards), permissions, scope, errors, audit, dates
└── modules/
    ├── auth/           login, logout, me · invitations
    ├── dashboard/      dashboard aggregate, global search
    ├── employees/      routes · service · schemas
    ├── transitions/    case list, detail and lifecycle · impact (preview + create for moves and departures)
    ├── responsibilities/  directory, handover plans, validation, successor suggestions
    ├── access/         access records and review, assets
    ├── details/        personal details (kinds, encryption, verification)
    ├── knowledge/      capture questions, structuring, validation lifecycle
    ├── portal/         the employee's own move or departure
    ├── onboarding/     create an onboarding draft · employee portal
    ├── workflow/       generate (template → workflow) · tasks (edit + execution) · gates · templates (CRUD)
    ├── readiness/      engine (pure) · service (loads tasks for the engine)
    ├── documents/      upload, download, delete against private storage
    └── notifications/  list, mark read · notify() helper · hourly reminder sweep
```

Modules still to add as their phase arrives: `analytics`, `ai`, `integrations`, `settings`.

### API conventions

- Errors: `{ "error": { "code", "message", "details?" } }`. Validation errors put per-field messages in `details.fields`.
- Lists: `?page&pageSize&sort&order` plus filters → `{ items, total, page, pageSize }`.
- Rate limits: 300 requests/minute per IP globally, 10/minute on login.

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/auth/login`, `/api/auth/logout` | Session start / end |
| GET | `/api/auth/me` | Current user, organisation, capabilities |
| GET | `/api/dashboard` | Everything on the dashboard, scoped to the user |
| GET | `/api/search?q=` | Global employee search |
| GET | `/api/employees` | Directory: search, filter, sort, paginate |
| GET | `/api/employees/options` | Departments, roles, locations, people for pickers |
| GET / PUT / DELETE | `/api/employees/:id` | Profile, update, delete |
| POST | `/api/employees` | Create |
| GET | `/api/transitions`, `/api/transitions/:id` | Case list (by type and status) and full detail with readiness |
| PATCH | `/api/transitions/:id` | Mentor, first-day plan, notes |
| POST | `/api/transitions/:id/submit`, `/activate`, `/approve`, `/reject`, `/complete`, `/cancel` | Lifecycle |
| POST | `/api/transitions/:id/tasks` · PUT / DELETE `/api/tasks/:id` | Edit the workflow |
| POST | `/api/tasks/:id/status` | start, complete, block, unblock, reopen, skip |
| POST | `/api/tasks/:id/approval` | Approve or send back a task that needs sign-off |
| POST | `/api/onboarding` | Create an onboarding draft (optionally with a new employee) |
| GET | `/api/portal` | The signed-in employee's own onboarding |
| GET / POST / PUT / DELETE | `/api/templates`, `/api/templates/:id` | Workflow templates |
| POST | `/api/documents` · GET `/api/documents/:id/download` · DELETE `/api/documents/:id` | Private documents |
| GET | `/api/users/assignable` | People who can own tasks |
| POST | `/api/internal-transitions/preview`, `/api/internal-transitions` | Impact preview and creation of an internal move |
| GET / POST | `/api/offboarding/preview/:employeeId`, `/api/offboarding` | Departure impact and creation |
| GET / POST / PUT / DELETE | `/api/responsibilities`, `/api/responsibilities/:id` | Responsibility directory |
| GET | `/api/responsibilities/migration` | Everything currently being handed over |
| GET / PUT / POST | `/api/responsibilities/:id/suggestions`, `/plan`, `/handover`, `/validate` | Handover lifecycle |
| GET | `/api/employees/:id/access` | Recorded access and assets |
| POST | `/api/access`, `/api/access/:id/decision`, `/api/access/:id/confirm` | Record access, decide, confirm applied |
| POST | `/api/assets`, `/api/assets/:id/return`, `/api/assets/:id/write-off` | Assets |
| GET / PUT | `/api/employees/:id/details`, `/api/employees/:id/details/:kind` | Personal details: list (masked) and submit |
| POST | `/api/details/:id/verify`, `/reject`, `/reveal` | HR verification; reveal is audited |
| POST | `/api/employees/:id/invite` | Create a one-time portal invitation |
| GET | `/api/portal/transition` | The signed-in employee's own move or departure |
| GET / POST / PUT / DELETE | `/api/knowledge`, `/api/knowledge/:id`, `/api/knowledge/options` | Knowledge directory and capture |
| POST / PUT | `/api/knowledge/:id/structure`, `/content`, `/successor`, `/approve`, `/validate`, `/return`, `/confirm` | Knowledge lifecycle |
| GET | `/api/documents/:id/preview` | Bytes for the in-app viewer (photos and PDFs) |
| GET / POST | `/api/auth/invite/:token` | Public: view and accept an invitation |
| GET | `/api/notifications` | Own notifications |
| POST | `/api/notifications/:id/read`, `/read-all` | Mark read |

## 2. Readiness engine

Input: a case's tasks (status, critical flag, due date, dependencies) and its target date. Output: score, status, blockers, risks, incomplete requirements.

| Status | Rule (first match wins) |
|---|---|
| **Blocked** | A critical task is blocked, or waits through its dependency chain on a blocked task, or is still open after the target date |
| **Ready** | Every task is done; or every critical task is done with nothing blocked (optional tasks may still be open or late) |
| **At risk** | A critical task is overdue; a critical task is open with ≤ 3 days to the target date; a non-critical task is blocked; or 3+ non-critical tasks are overdue |
| **In progress** | Otherwise |

The score is weighted completion (critical tasks count 3×). It is shown next to the status, never instead of it: in the demo data one onboarding is 76% complete and still Blocked because the laptop cannot ship.

## 3. Workflow rules

A case moves **Draft → (Awaiting approval) → Active → Completed**, or to **Cancelled** with a reason.

- **Draft.** The workflow is generated from a template. Tasks can be edited, added, removed and reassigned. Nobody is notified and no task can be worked.
- **Activation** is an approval: it needs `transitions:approve`, and nobody activates their own transition. Task owners are notified once.
- **Task execution** is open to the task's owner and to people managing the case. The server enforces, in every case:
  - a task cannot start or complete while a dependency is open;
  - a task marked *needs evidence* cannot complete without an attached file;
  - a task marked *needs approval* stays open until someone other than the person who did it approves it;
  - blocking and skipping need a written reason; critical tasks cannot be skipped;
  - every status write re-checks the previous status, so two people cannot act on the same state.
- **Completion** requires readiness Ready and the target date reached. Optional tasks still open are closed as *skipped* and counted in the audit entry. Completing an onboarding marks the employee Active.
- **Editing a template never changes existing workflows.**

### Personal details and invitations

- **What is collected.** Aadhaar, PAN, bank account, address, and phone with an emergency contact. Which are required is the organisation setting `onboarding.requiredDetails` (default: all five). Each is defined once in `modules/details/kinds.ts`: validation, what is stored, how it is masked, whether proof is needed.
- **Flow.** The employee enters values and uploads proof in their portal → *Awaiting verification* → People Operations checks the values against the proof and verifies, or sends it back with a reason → the employee corrects and resubmits. Changing a verified detail sends it back for verification.
- **Tied to readiness.** The employee's document task carries the gate *every personal detail submitted*, and HR's verification task *every personal detail verified*, so neither can be ticked off early.
- **Protection.**
  - Values are encrypted with AES-256-GCM (`shared/crypto.ts`). The key is `DATA_ENCRYPTION_KEY`, kept outside the database.
  - **The full Aadhaar number is never stored.** It is checksum-validated on entry and only the last four digits are kept.
  - Screens show masked values. Revealing full values is limited to `employees:view_sensitive` (HR and admins) and every reveal is written to the audit trail.
  - Managers, IT and Security see only whether each item is done — never values or files, even with tasks on the same onboarding.
  - Proof documents are readable only by the employee and HR. Every document download is logged.
  - Audit entries record that details were entered or viewed, never the values.
  - If an onboarding is cancelled for someone who never joined, their details and proof files are deleted.
- **Invitations.** HR creates a one-time link for an employee. It carries a 256-bit random token (only its hash is stored), works once, expires in 7 days, and is replaced by any newer link. Opening it lets the employee choose a password, which creates their login and assigns them their own tasks. Until email delivery is configured the link is shown once to HR to send by hand.

### Knowledge handover

- **Capture.** The owner answers twelve guided questions (`modules/knowledge/structure.ts`). Three are required; the rest may be left empty.
- **Structuring** arranges the answers into a document (summary, purpose, scope, dependencies, procedure, common issues, troubleshooting, recovery, related systems, gaps, notes for the successor). It only rearranges what was written. A section the owner did not cover stays empty and is shown as "Not provided", so gaps stay visible. It runs through one function, `structure()`, which is rule-based today; an AI provider can sit behind it in Phase 7 with its output validated against the same schema and the rules as fallback.
- **Four judgements, none skippable:** captured → structured → **owner approves** → **successor validates** (or sends it back with questions) → **manager confirms** → verified. Each step is restricted to that person: only the owner approves, only the named successor validates, and only someone above the owner (or People Operations) who is not the successor confirms. A document existing never makes knowledge verified.
- After owner approval the document is locked. A successor's questions return it to the owner.
- **Tied to offboarding.** The "Capture knowledge" task carries the gate *knowledge captured and approved*: every responsibility flagged as undocumented needs an approved item, and no item on the case may still be a draft. The handover-validation gate additionally requires the successor to have validated the knowledge.

### Files

- Every stored file is encrypted with AES-256-GCM before it reaches the storage driver (`shared/storage.ts`), using `DATA_ENCRYPTION_KEY`. Someone who can read the disk or bucket cannot read the documents.
- **Preview.** Photos and PDFs open in an in-app viewer: the app fetches the bytes with the session, shows them from memory, and releases them when the viewer closes. The preview route sends a sandboxing content-security policy in case the URL is opened directly. Other formats are download-only. Views and downloads are both written to the audit trail.

### The employee's own workspace

`/portal` shows an employee whichever transition they are in: onboarding, an internal move, or their offboarding. For a move or departure (`GET /api/portal/transition`) it lists their tasks with unmet conditions explained, their handovers (they can mark a planned handover done, but not plan it), knowledge still to write up, assets to return, and their own documents with an upload. It appears only once the transition is active.

### Moves and departures

- **Impact is read from records, never inferred.** Previews list responsibilities, access, assets, knowledge, direct reports and work owed to others. Anything the records cannot answer is returned as `notTracked` and shown as "Not in the records".
- **Internal move.** The case stores a snapshot of the current state and the proposed one. Access the new role needs is created as a *proposal*; access no longer covered is put under review. The employee's profile changes only when the move is approved **and** completed.
- **Departure.** Activation sets the employee to On notice. Completion sets them to Departed, disables their login and ends their sessions.
- **Responsibilities** move in three steps: plan (transfer, split, team, or unassigned) → handed over → validated by whoever takes it on. **Ownership changes only at validation.** Validating on someone's behalf, or accepting that nobody owns something, requires a written reason.
- **Successor suggestions** are ranked from recorded department, role, skills and current load, each with its reasons. They assign nothing; a person chooses.
- **Access** is never changed by NEXORA. Security decides (revoke / retain, grant / deny), a *different* person applies the change in the real system and confirms it, and only then does the record change. Retaining or denying needs a reason.
- **Task gates** tie tasks to records: a task with a gate cannot be completed until its condition holds (every responsibility planned, every handover validated, every access entry decided, every change confirmed, every asset returned). Completion of a move or departure re-checks the same conditions regardless of how the workflow was built.
- **Cancelling** a case releases what it put under review: proposed access is removed, reviewed access is released, unvalidated handovers return to their owner.

**Documents** are stored under random keys outside the web root and served only through an authorised route, always as a download. Uploads are limited by size, by an allow-list of types, and by a file-signature check. A document can be read by people managing the case, the employee it is about, its uploader, and the owner of the task it is attached to — holding a different task on the same case is not enough.

**Reminders** (due soon, overdue, joining soon, departure approaching) come from an hourly in-process sweep. Each carries a de-duplication key, so a reminder is created once however often the sweep runs. Email copies are sent only for approvals, blockers and new task assignments, at most one per person per event, and only when the organisation has switched email on.

## 4. Data model

Full schema: `backend/prisma/schema.prisma`.

```
Organization ─┬─ User ── Session
              ├─ Department ── DepartmentRequirement · Role ── RoleRequirement (access / equipment / training)
              ├─ Employee (manager → Employee, department, role)
              ├─ TransitionCase (onboarding | internal | offboarding; from/to state, mentor, first-day plan)
              │     ├─ CaseRequirement (equipment / access / training for this case)
              │     └─ Workflow ── WorkflowTask ── TaskDependency
              ├─ WorkflowTemplate ── WorkflowTemplateTask ── TemplateTaskDependency
              ├─ Responsibility (owner, plan, successors, team, case) ── ResponsibilitySuccessor
              ├─ AccessGrant (system, status, decision, decided by, confirmed by, case) · Asset
              ├─ KnowledgeItem (owner, successor, responsibility, case; 5-step lifecycle)
              ├─ EmployeeDetail (kind, status, encrypted values, masked summary) · UserInvite
              ├─ Document · Notification · ActivityLog
              ├─ AIConversation ── AIMessage
              └─ OrganizationSetting (key → JSON)
```

- Relationships are real foreign keys. JSON is used only for flexible content: knowledge answers and structured sections, audit metadata, settings.
- `User` (login + permission role) is separate from `Employee` (HR record); a user may link to one employee.
- `Role` is the job role and carries requirements; `SystemRole` (enum on `User`) is the permission role.
- `KnowledgeItem.status` runs Captured → Structured → Owner approved → Successor validated → Verified. A document existing never implies Verified.

## 5. Roadmap

| Phase | Scope | Status |
|---|---|---|
| 1 Foundation | Repo, frontend, backend, PostgreSQL, Prisma, auth, permissions, design system, app layout, dashboard, notifications | **Done** |
| 2 Employees | Directory (search, filters, sort, pagination), profile, create, edit, delete | **Done** |
| 3 Onboarding | Guided creation, template directory and editor, draft workflow editing, task execution with dependency enforcement, evidence upload, task approvals, employee portal, reminders, email abstraction | **Done** |
| 4 Readiness | Engine, readiness panel with blockers, risks and dependency chains, critical-path timeline, department requirements, `readyAt` tracking | **Done** |
| 5 Internal moves and offboarding | Impact preview, move and departure workspaces, responsibility directory and migration workspace, access review with separation of duties, assets, task gates | **Done** |
| 6 Knowledge | Guided capture, rule-based structuring, owner → successor → manager validation, knowledge gates on offboarding, employee workspace for moves and departures, encrypted files with in-app preview | **Done** |
| 7 AI and analytics | Optional AI service (Gemini or none), assistant panel and page, AI knowledge structuring, task suggestions for templates, reminder drafts, analytics page | **Done** |
| 8 Production | Security review, Docker images, reverse proxy + HTTPS, backups, monitoring | |
| 9 Leave and attendance | Leave types, ledger-based balances, requests and approvals, holidays, team calendar; web clock-in/out, day status, team view, corrections; working-time policy | **Done** |
| 10 Timesheets and utilisation | Projects, allocations, weekly timesheets with approval, utilisation by person and project, planned workload in successor suggestions | **Done** |
| 11 Payroll | Payroll role, salary structures, monthly run from attendance and leave, two-person approval, payslips, one-off adjustments, loans, configurable statutory rates | **Done** |
| 11b Full-and-final settlement | Final-month salary, leave encashment, gratuity, notice recovery, loan balances and manual items; two-person approval; a task gate for offboarding | **Done** |
| 16 Resignations, role suggestions, modules | Self-service resignation accepted by People Operations, departures approved by People Operations, login-role suggestions, module switches | **Done** |
| 17 Payroll outputs | Bank file, provident fund and ESI returns, tax lists, salary register, payslip PDF, yearly tax statement, Form 16 upload | **Done** |
| 15 Income tax | Two regimes, yearly declarations with proofs verified by payroll, previous-employer income, tax worked out from the year to date and explained on each payslip | **Done** |
| 14 Salary structure and state rules | CTC, allowances, mid-month revisions, arrears, professional tax and welfare fund by state with two-person rule changes, payroll-owned salary tasks | **Done** |
| 13 Settings and account security | Password change and reset, two-step sign-in, sessions, users and roles, organisation settings, policies and consent, data retention | **Done** |
| 12 Expenses, helpdesk, performance | Expense claims repaid through payroll; a helpdesk routed by team; goals and review cycles | **Done** |

The sidebar lists a module only once its pages exist, so navigation never leads to a dead end.

## 5a. AI and analytics

**AI is optional and only ever proposes.** `AI_PROVIDER=none` (the default) hides every AI control; nothing else changes.

- One module, `backend/src/modules/ai`. `provider.ts` is the only file that talks to a model (Gemini over REST, or a `mock` provider used by tests). Adding a provider means adding one function there.
- The model never touches the database. `service.ts` builds a text context from the same permission-scoped services the pages use, so the assistant can only describe what the person asking is already allowed to see. Personal details (Aadhaar, PAN, bank, address, phone) and email addresses are never put in the context.
- Every answer is parsed against a zod schema, with one retry. Links are kept only if they are on the allow-list built for that context; policy citations only if they name a real policy. Anything else is dropped.
- AI output is a proposal a person acts on: a suggested template task is added to the unsaved form, a reminder draft lands in an editable box and a person sends it, structured knowledge still needs owner, successor and manager validation. Readiness is never produced by AI.
- Conversations are stored per user (`AIConversation`, `AIMessage`) and can be deleted by their owner.

| Endpoint | Purpose |
|---|---|
| `GET /ai/status` | Whether AI is on |
| `POST /ai/chat`, `GET/DELETE /ai/conversations[/:id]` | Assistant |
| `POST /ai/suggest-tasks` | Template task proposals (`templates:manage`) |
| `POST /ai/draft-reminder/:taskId` | Reminder wording (`transitions:create`) |
| `POST /tasks/:id/remind` | Send a reminder, written by a person; one per task per day |
| `GET /analytics?days=&departmentId=` | Analytics (`analytics:view`: HR and administrators) |

**Analytics** are computed on request from live records for transitions started in the chosen period. A figure with nothing behind it is returned as `null` and shown as "No data", never as zero. "Common blockers" counts block events from the audit trail.

## 5b. Leave and attendance

Shared rules live in `modules/time`: `calc.ts` is pure and unit-tested (working days, leave cost, grants, day status); `policy.ts` loads the working-time policy and holidays and decides who may approve.

**Leave**
- A balance is never stored. It is the sum of an append-only ledger (`LeaveLedgerEntry`: grant, carry-forward, taken, reversal, adjustment), so every figure can be explained and nothing is overwritten.
- Grants are issued lazily and idempotently (a unique key per employee, type, year and month). Monthly types add one twelfth each month; upfront types grant the year in January, pro-rated for joiners. Carry-forward is decided once, when the new year is first touched.
- Creating, deciding, cancelling and adjusting take a per-employee database lock, so two simultaneous requests cannot spend the same days.
- A request is priced in working days when it is made (weekends and the employee's location holidays cost nothing). Next year's leave is checked against that year's entitlement.
- Cancelling approved leave adds a reversal; the original deduction stays on the ledger.

**Attendance**
- One summary row per employee per calendar day in the organisation's time zone, plus the raw clock events, which are never edited.
- A session open for 16 hours or more is a missed clock-out. It is flagged, not counted, and fixed through a correction.
- A correction is requested by the employee and approved by someone else; approval replaces the day's totals and marks the day as corrected.
- Day status is computed on read from attendance, approved leave, holidays and the policy, so changing the policy or a holiday never needs a backfill.

**Who can do what**

| | Employee | Manager (reporting line) | People operations / Admin |
|---|---|---|---|
| Own leave, attendance, corrections | Yes | Yes | Yes |
| See team leave and attendance | No | Own reporting line | Everyone |
| Approve leave and corrections | No | Own reporting line | Everyone |
| Leave types, holidays, working time, balance adjustments | No | No | Yes (`leave:manage`, `attendance:manage`) |

Nobody approves their own request or adjusts their own balance, whatever their role. A request from someone outside your scope returns "not found".

## 5c. Projects, timesheets and utilisation

- **Projects and allocations** (`modules/projects`). An allocation is a plan: a share of someone's time on a project over a period. Managers run the projects they lead; people operations and administrators can change any. Planning crosses reporting lines, so project managers get a people lookup that returns a name and job title only.
- **Timesheets** (`modules/timesheets`). One per employee per week, Monday to Sunday. Time goes on active projects the person is planned on for that date, or on projects open to everyone. A week is saved as a whole in one transaction. Draft → submitted → approved or sent back; an approved week is locked and only people operations can reopen it, with a reason.
- Each entry copies the project's billable setting when it is logged, so changing a project later does not rewrite history.
- The week view shows attendance beside logged time. They are not forced to match; a difference of more than 10% is pointed out to the approver.
- **Utilisation** compares logged and billable time with available time: working days, less holidays and approved leave. Only submitted and approved weeks count; unsubmitted time is reported separately so it does not read as idle.
- Planning warnings are computed, not stored: someone planned over 100% across active projects, and someone on notice whose allocation runs past their last day.

| | Employee | Manager | People operations / Admin |
|---|---|---|---|
| Own timesheet | Yes | Yes | Yes |
| Approve timesheets, see utilisation | No | Own reporting line | Everyone |
| Reopen an approved week | No | No | Yes |
| Create and plan projects | No | Projects they lead | Any project |
| See projects | Their own and open ones | All | All |

## 5d. Payroll

**What it is and is not.** Payroll calculates pay, gets it approved and produces payslips. It does not move money and does not file statutory returns. Provident fund, ESI, professional tax and income tax are calculated from configurable rates and are **estimates**: one set of rates for the whole organisation, tax projected from the current salary with no declarations or year-to-date figures. A payroll professional must confirm them before real salaries are paid.

**Confidentiality**
- Everything that belongs to one person is stored encrypted with the same key as personal details: salary structures, every payslip line, adjustment amounts, loan amounts and balances. Only a run's organisation-level totals are stored in the clear.
- Payroll audit entries carry no amounts and are not linked to the employee, so they never appear in profile or dashboard activity feeds. Viewing the salary list, someone else's salary or payslip, or a run is itself recorded.
- Salary figures are never placed in the AI assistant's context.

**Roles**

| | Employee | Manager | People operations | Payroll | Administrator |
|---|---|---|---|---|---|
| Own salary, payslips, loans | Yes | Yes | Yes | Yes | Yes |
| See salaries, runs, anyone's payslip | No | No | Yes | Yes | Yes |
| Set salaries, adjustments, loans; calculate, submit, record payment | No | No | No | Yes | Yes |
| Approve a run; change the rates | No | No | No | No | Yes |

Managers cannot see their reports' pay. The Payroll role sees the employee directory but not identity documents (only whether bank details are verified).

**Rules enforced in the service**
- Two people: whoever submitted a run cannot approve it, including an administrator. A submitted run can be withdrawn, so it is never stuck.
- Nobody sets their own salary, adjustment or loan.
- A run is a draft until approved and can be recalculated freely. Approval is the only step with side effects, and they happen in one transaction: payslips are released, loan balances reduced, adjustments marked as used.
- An approved month is locked: salaries and adjustments cannot be changed inside it.
- "Paid" records, with a bank reference, that someone made the transfer.

**Calculation** (`modules/payroll/calc.ts`, pure and unit-tested)
- Paid days = calendar days employed in the month, less unpaid days. Unpaid days are unpaid leave, plus days marked absent in attendance if the organisation chooses (counted only from the day attendance was first used).
- Fixed pay is split into basic, HRA and a special allowance that absorbs rounding, so the lines always add up to the gross.
- Loan repayments come last and never exceed what is owed or what is left to pay.
- Each payslip is checked for things a reviewer should see: no verified bank details, deductions above pay, a change of more than 20% from the previous payslip, more than five unpaid days, a part month, a missing clock-out.

**Salary structure**
- A salary is a monthly gross with an effective date. It can record the yearly cost-to-company it came from; the organisation decides what CTC includes (employer provident fund, employer ESI, gratuity set aside), and a calculator turns a CTC into the gross that does not exceed it.
- Gross is split into basic, HRA, any allowances the organisation defines (a fixed amount or a share of basic), and a special allowance that takes what is left.
- A change during a month is paid by the day. Each stretch has its own paid and unpaid days, and the payslip is flagged.
- Months already approved are never recalculated. A backdated increase starts in the first open month and the shortfall for the paid months, worked out from the days actually paid, is added there as one earning. A backdated reduction is refused.

**Rules by state** (`payroll/statutory.ts`)
- Professional tax and the labour welfare fund depend on where someone works. Each work location belongs to a state (or to none); a salary record can name a state for someone with no office.
- A state's rules are versioned by the month they start. They cover monthly or half-yearly professional tax, slabs, month-specific amounts, and the welfare fund's amounts and months.
- Payroll proposes a version with its source; an administrator who did not propose it approves. Approved versions are never edited. Rules cannot change for a month that is already approved.
- "Confirmed" records who last vouched for the figures. A run stores the rules it used and says which states' rules nobody has confirmed in its financial year.
- Someone to whom professional tax applies but whose state is unknown has nothing deducted and a flagged payslip.

**Income tax** (`payroll/tax.ts`, `taxForMonth` in `payroll/calc.ts`)
- Each month's tax comes from the whole financial year: income paid so far, this month, and the months still to come at the current salary; less what the regime allows; less tax already deducted; spread over the months left. A raise, a bonus or a newly verified proof is therefore caught up over the rest of the year. Someone in their last month pays whatever remains.
- Two regimes, each with its own rates. The employee chooses once a year; afterwards only payroll changes it, with a reason. Someone who has not chosen is on the organisation's default.
- Under the old regime people declare rent, investments, insurance, pension contributions and home loan interest. Provident fund deducted in payroll counts towards section 80C automatically, professional tax paid is taken off, and each heading has a yearly limit.
- Declared amounts count until the proof month (January by default). From then until March only amounts payroll has verified against an uploaded proof count, and payslips affected are flagged. A line cannot be verified without a proof, payroll can accept less than was declared with a reason, changing a decided line sends it back, and nobody decides their own.
- Income from a previous employer counts at once; the tax that employer deducted counts only after payroll verifies it.
- Months of the year that were paid before payroll was run here are taken as paid at the current salary with their share of tax deducted, so an organisation can start mid-year.
- A repaid expense is marked as not taxable and left out of income.
- Every payslip stores how its tax was arrived at, and shows it. Declarations and proofs are encrypted; audit entries carry no amounts.
- Rates, limits and the proof month are changed by an administrator only.

**Salary tasks.** Workflow tasks can be owned by Payroll. The seeded onboarding template has "Set salary" and the role-change template "Review salary", both tied to a condition: a salary on record (for a move, one recorded since the case opened, even if the amount is unchanged). Other roles see the task and its status, never the amount.

## 5e. Full-and-final settlement

Prepared by payroll once someone has a last working day (`modules/payroll/settlement.ts`; the arithmetic is in `settlement-calc.ts`, pure and unit-tested). One per employee.

**What it contains**
- The final month's salary up to the last day, by the same rules as a payslip, unless a payroll run already paid that month.
- Unused leave of the types marked "paid out on leaving", including what accrues by the last day, at a day of basic (or gross) pay.
- Gratuity after the qualifying years: fifteen days of basic pay per year, a final six months or more counting as a year.
- Recoveries: notice not served (a day's gross each), the whole balance of any loan, and manual lines such as an asset that will not be returned.
- If deductions exceed what is owed, the result is shown as owed by the employee.

**Rules**
- The same controls as a payroll run: draft, submitted, approved, paid; whoever submitted cannot approve; nobody handles their own; amounts encrypted; audited without amounts.
- Calculating only reads. Approval is the one step with effects, in one transaction: loans are cleared, the paid-out leave is taken off the balance as an explained ledger entry (leaving it at zero), the month's one-off adjustments are used up, and the employee can see the statement.
- **No double payment.** From the moment a settlement that includes the final month is submitted, the monthly run leaves that person out and says why. A run calculated earlier cannot be submitted until it is recalculated; a settlement cannot be submitted while a run that includes the person awaits approval, or after a run has paid them.
- If the last working day changes, the settlement is marked stale and must be recalculated before it can be submitted.
- Things to review are flagged: calculated before the last day, assets still held (listed by name), no verified bank details, the employee owes.

**Offboarding.** A task can carry the gate "the full-and-final settlement is approved" (choose it in the template editor or when adding a task). The task cannot be completed until payroll's settlement is approved, and the message says whether it has not been started or not been approved. People handling the case can see only how far the settlement has got, never the amounts.

Estimates: leave encashment and gratuity follow configurable rules, and the tax treatment of those payments is not calculated.

## 5f. Expenses, helpdesk and performance

**Expenses** (`modules/expenses`)
- One claim per receipt. The receipt (PDF or photo, type checked against its contents) is stored encrypted and served so that nothing in it can run.
- Policy is per organisation: a receipt threshold and a per-claim limit for each category. Over the limit needs a reason from the employee and from the approver. The same amount on the same day as another claim is flagged, not blocked.
- Decided by the employee's reporting line or by finance (`expenses:manage`: Payroll and administrators), never by the claimant.
- An approved claim is not paid here. It becomes a one-off earning in the first payroll month that is still open, so it passes payroll's own two-person approval and appears on the payslip. The claim shows scheduled, repaid, or held if payroll removes it.

**Helpdesk** (`modules/helpdesk`)
- The category decides the team: pay to Payroll, IT to IT, everything else to People Operations. Administrators are on every team.
- A ticket is readable only by whoever raised it and that team. Other support teams, managers and the AI assistant cannot see it. Moving a ticket to another category moves it out of the first team's view.
- Nobody handles a ticket they raised. Internal notes are never returned to the requester.
- A handler resolves; only the requester closes or reopens.
- Subjects and bodies are kept out of notifications and the audit trail, because they are often personal.

**Performance** (`modules/performance`)
- Goals belong to an employee and are visible to them, their reporting line and People Operations. Progress is recorded as dated check-ins.
- A review cycle gives every current employee a review written by their manager as of the launch date. One cycle runs at a time.
- Self-assessment → manager review → shared → acknowledged. The self-assessment is hidden from the reviewer until submitted; the manager's review and rating are hidden from the employee, and from People Operations, until shared. After each step that side can no longer be edited.
- Only the assigned reviewer writes and reads a review: being further up the reporting line does not grant access. Nobody reviews themselves.
- Review text, ratings and the employee's response are stored encrypted. People Operations see rating counts only for reviews that have been shared.

| | Employee | Manager | People operations | Payroll | IT | Administrator |
|---|---|---|---|---|---|---|
| Claim expenses, raise tickets, own goals and review | Yes | Yes | Yes | Yes | Yes | Yes |
| Approve expense claims | No | Reporting line | No | All | No | All |
| Expense policy | No | No | No | Yes | No | Yes |
| Handle tickets | No | No | People topics | Pay topics | IT topics | All |
| Run review cycles, reassign reviewers | No | No | Yes | No | No | Yes |

## 5g. Account security, settings, policies and retention

**Sign-in**
- Passwords are hashed with scrypt. Changing one needs the current password and signs out every other device.
- **Two-step sign-in** is the standard authenticator-app scheme (RFC 6238; `shared/totp.ts`, tested against the published vectors). The secret is stored encrypted and takes effect only after a first code proves the app has it. Ten recovery codes are shown once and stored hashed.
- With it on, a correct password yields a five-minute ticket, not a session. The session is created after a correct code. Five wrong codes spend the ticket. A code, or a recovery code, is accepted once.
- Turning it off, or replacing recovery codes, needs the password and a code.
- An administrator can require it per role. People in those roles can reach only their account pages until they set it up, and cannot turn it off. An administrator cannot require it for their own role before having it.
- **Password reset** is a one-time link (one hour from "forgot password", 24 hours when an administrator creates it). Only its hash is stored. Using it signs the person out everywhere. It never bypasses two-step sign-in. Asking for a reset answers identically whether or not the address exists.
- An administrator can reset someone's two-step sign-in if they lose their phone; the person is told.
- Every security change is audited (never with a password, secret or code) and the account owner gets a notification.

**Users and roles** (administrators): change a role, deactivate or reactivate a login. Either takes effect at once by ending the person's sessions. Nobody changes their own role or deactivates themselves.

**Organisation settings** (administrators): name, email copies of notifications, the security policy, and the joiner portal's content.

**Policies and consent** (`modules/policies`; published by People Operations)
- A document has versions. Accepting records who, which version and when, and is never edited. Text that people have accepted cannot be changed without publishing a new version, which asks everyone again.
- A policy can carry the full document as an attached PDF, stored encrypted and opened through a permission check. The file is part of the version: once anyone has accepted a version, its document cannot be replaced or removed without publishing a new one. Only real PDFs are accepted.
- A document marked as the privacy notice doubles as consent: the organisation can require it to be accepted before someone submits their own identity and bank details.

**Retention** (administrators)
- Periods are set per kind of data: read notifications, assistant conversations, resolved tickets, the personal details of former employees (with their proof documents), and the audit trail (never less than a year).
- Nothing is deleted automatically. The page previews exactly what a run would remove, naming the former employees affected; the administrator types DELETE to run it. The run is itself recorded.
- Pay, leave, attendance, timesheets and employment records are never removed by retention.

## 5h. Resignations, login roles and modules

**Resignations** (`modules/resignations`)
- An employee submits a resignation with the last day they would like and a reason. It starts nothing by itself, and they can withdraw it until it is accepted.
- People Operations accept it with the agreed last day, which drafts the offboarding. That offboarding is then approved and run like any other. Nobody accepts their own.
- The reason is stored encrypted and is readable by the employee, their managers and People Operations. It is not copied into the offboarding case or the audit trail.
- A manager sees resignations in their reporting line but does not decide them.

**Departures need People Operations.** A manager can start an offboarding for their team but cannot approve it: they submit it, and People Operations or an administrator approve. Internal moves are unchanged.

**Login roles.** NEXORA never changes a login role by itself. Settings shows, from who reports to whom, logins that may no longer fit: an employee login for someone who now leads people, or a manager login with nobody reporting to it. When an internal move completes and leaves someone leading people on an employee login, the administrators are notified. An administrator makes the change.

**Modules** (`shared/modules.ts`)
- Attendance, leave, projects, timesheets, payroll, expenses, performance, helpdesk and analytics can each be switched off by an administrator. The core (people, onboarding, moves, offboarding, responsibilities, knowledge, settings) is always on.
- Off is enforced on the server: every route of that module answers "not found" for everyone, and the menu hides it. Nothing is deleted, so switching it back on restores everything.
- Timesheets need projects and expenses need payroll; the settings refuse an inconsistent combination.

## 5i. Payroll outputs

What leaves payroll once a run is approved (`modules/payroll/outputs.ts`, `pdf.ts`).

**Files for a run.** Bank transfer file (CSV), provident fund return (EPFO ECR text), ESI contribution file, professional tax and welfare fund by state, income tax deducted, and the salary register.
- They exist only for an approved or paid run, so they always match what was approved.
- NEXORA produces the files. A person uploads them to the bank or the portal; nothing here claims that happened, and "paid" is still recorded by hand with the bank's reference.
- Nothing is invented. Someone with no verified bank account, no UAN or no ESI number is left out of that file and named with the reason. A missing PAN is written as "PAN not verified".
- They hold account and tax numbers, so producing them needs `payroll:prepare`. Each download is recorded with the file and the row count, never amounts.
- Text cells are quoted, and anything a spreadsheet would run as a formula is neutralised.

**Registrations.** The organisation's PAN, TAN, provident fund and ESI codes are settings an administrator changes. Each person's UAN and ESI number are recorded by payroll, stored encrypted, shown in full to payroll and masked to other payroll viewers.

**Payslip PDF.** The same payslip and the same access rule as the screen. PAN and bank account are masked on it. A payslip that is not yet approved is watermarked as a draft and is not available to the employee.

**The year.** A salary and tax statement per financial year is produced from approved payslips, for the employee or a payroll viewer. It states that it is not Form 16. Form 16 is issued from the tax department's portal: payroll uploads the issued PDF, the employee is told and downloads it. NEXORA does not generate Form 16.

**Not modelled.** The bank file is a generic layout, not a particular bank's. The ECR does not handle people over 58 or outside the pension scheme. The higher deduction rate for a missing PAN is not applied. Quarterly return files (24Q) are not produced; the monthly tax file gives the figures for them.

## 6. Design system

Tokens live in `frontend/src/app/globals.css`; components use semantic classes only.

**Colour** — dark graphite is primary, light is fully supported.

| Token | Dark | Light | Use |
|---|---|---|---|
| `background` | `#0b0c10` | `#f5f5fa` | Page |
| `card` / `popover` | `#13151b` / `#171920` | `#ffffff` | Panels / menus |
| `foreground` / `muted-foreground` | `#ecedf3` / `#9ea4b5` | `#15161d` / `#5a5f6f` | Text (both ≥ 4.5:1) |
| `primary` (lavender) | `#a99bff` with dark text | `#5644d8` with white text | Primary actions, focus ring |
| `electric` | `#5b9dff` | `#1f5fe0` | Secondary accent |
| `viz-1 / viz-2 / viz-3` | blue / orange / violet | darker steps | Chart series, in fixed order; checked for colour-blind separation in both themes. Never used for status |
| `status-ready / progress / risk / blocked` | green / blue / amber / red | darker equivalents | Readiness. Always paired with an icon and a label |

**Type** — Plus Jakarta Sans. Page title 24/semibold, panel title 14/semibold, body 14, meta 12. Numbers use tabular figures.

**Shape and depth** — radius 12px (panels 16px, controls 8–12px). Two shadows: `panel` and `float`.

**Surfaces**
- `panel`: solid card for content, tables and forms.
- `glass`: translucent, blurred. Reserved for floating chrome — sidebar, top bar, menus, dialogs, search results. Never on tables or forms.
- A soft lavender/blue ambient gradient sits behind the app; glass surfaces blur it.

**Motion** (`frontend/src/lib/motion.ts`) — one easing curve; hover 150ms, small interactions 200ms, overlays 240ms, page 260ms. Sections stagger in; items inside them do not animate individually. `prefers-reduced-motion` is honoured in CSS and in Framer Motion.

**Reusable components** (`frontend/src/components/shared`) — `Panel`, `PageHeader`, `Field` (label + hint + inline error), `EmptyState`, `ErrorState`, `ReadinessBadge`, `ReadinessBar`, `PersonAvatar`, `RequirePermission`; plus shadcn primitives in `components/ui`.

**Rules**
- Every list has loading (skeleton), empty, and error-with-retry states.
- Success is shown only after the backend confirms.
- Touch targets are at least 44px on touch devices; no horizontal scroll at 375px.
- Tables become lists on phones; the sidebar becomes a drawer below 1024px.

## 7. Known limitations

- Calendar-day calculations use UTC. An organisation time zone setting is planned with Settings.
- Notifications poll every 60 seconds; there is no push channel.
- Employee profile pictures are not uploadable yet (initials are shown).
- No email service is connected (Phase 8), so invitation and reset links are passed on by hand and "forgot password" cannot deliver its link yet. Two-step sign-in supports authenticator apps only: no SMS, passkeys or single sign-on. There is no lockout after repeated wrong passwords beyond the request rate limit.
- Uploaded files are encrypted at rest but not virus-scanned. Files stored before encryption was added remain readable as they were.
- Without AI, knowledge structuring is rule-based: it arranges answers but does not rewrite or summarise them.
- The Gemini provider is verified live for chat and task suggestions. When the configured model is overloaded or slow (frequent on the free tier) the request is answered by `gemini-flash-lite-latest`, whose answers are shorter. On Google's free tier, submitted content may be used to improve Google's products, so use demo data only or enable billing.
- Assistant answers are not streamed, and AI calls share the general rate limit rather than having a budget of their own.
- Analytics has no export and no custom date range; periods are 30, 90, 180 or 365 days.
- A successor needs a login to validate knowledge; the page says so and points to the invitation when they have none.
- Aadhaar handling follows a conservative default (last four digits only). Confirm your obligations under Aadhaar and data-protection rules with whoever advises you on compliance.
- Retention removes data from the live database only; copies in backups last until the backups expire. There is no "export my data" for an individual, and retention does not run on a schedule.
- The encryption key has no rotation tooling: changing `DATA_ENCRYPTION_KEY` makes existing details unreadable.
- File storage uses the local disk driver. The S3-compatible driver and virus scanning are Phase 8.
- Access records are maintained by hand (seeded from role requirements). There is no identity-provider integration, so NEXORA cannot verify that a confirmed change was really made.
- Leave uses the calendar year, and a request cannot cross into a new year (make one per year). An organisation that starts using leave mid-year gets grants from January of that year; earlier history is entered as balance adjustments.
- Attendance is web clock-in only: no biometric devices, location checks, shifts or overtime rules. One working-time policy applies to the whole organisation.
- Leave, attendance and timesheets are not yet shown on the employee profile, the dashboard or in the assistant's context. Planned project workload feeds successor suggestions; leave does not yet.
- Timesheets have no per-entry notes in the grid, no invoicing or rates, and no reminders for unsubmitted weeks. A project has one manager.
- Payroll: amounts are shown in rupees only; there is no bank file export, payslip PDF file, PF or ESI contribution file, or Form 16. Income tax does not model surcharge on very high incomes, marginal relief near the rebate limit, perquisites, or tax on the leave encashment and gratuity in a final settlement; the old-regime figures are unverified defaults; only the current financial year can be declared; and months before go-live are assumed, not imported. Arrears are paid as gross: provident fund and income tax on them are not recalculated. State rules do not model exemptions by gender, age or disability, or part-period liability for half-yearly professional tax. The seeded state figures are unverified demo values. Organisation-wide rates (provident fund, ESI, income tax) are changed by an administrator alone, without a second approver or effective dates. There are no pay grades: allowances are defined once for the organisation. National rates have no effective dates, so change them only between financial years. A settlement covers only the final month's salary (earlier unpaid months are not picked up), and the seeded offboarding template does not include the settlement task: add it in the template editor. Encrypted amounts cannot be searched or totalled in the database.
- Expenses are in rupees, one receipt per claim, with no mileage or per-diem rates and a single approval step before payroll. Helpdesk has no attachments, service-level timers or email replies. Performance has one review template, no 360 feedback, calibration or goal weighting, and a manager's draft is lost if the reviewer is changed.
- Login is limited to 10 attempts a minute per address, so the two end-to-end suites must be run about a minute apart.
