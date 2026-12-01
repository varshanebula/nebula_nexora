/**
 * Demo data for development. Everything belongs to one organisation flagged
 * isDemo, so re-running this script wipes and rebuilds only the demo tenant.
 * All people and the company are fictional. Dates are relative to today so the
 * dashboard always looks current.
 *
 *   npm run db:seed    rebuild demo data
 *   npm run db:reset   drop the database, re-apply migrations, then seed
 */
import { PrismaClient, type Prisma, type TaskOwnerRole, type TaskStatus } from '@prisma/client';
import { instantiateWorkflow, resolveOwners } from '../src/modules/workflow/generate.js';
import { hashPassword } from '../src/shared/auth.js';
import { encryptJson } from '../src/shared/crypto.js';
import { addDays, startOfDay } from '../src/shared/dates.js';
import { localDate, zonedTime } from '../src/shared/tz.js';
import { newStorageKey, storage } from '../src/shared/storage.js';
import { DEFAULT_SETTINGS } from '../src/modules/payroll/calc.js';
import { createRun, decideRun, markPaid, submitRun } from '../src/modules/payroll/service.js';
import { recalculateSettlement, startSettlement } from '../src/modules/payroll/settlement.js';
import { DEFAULT_POLICY, countLeaveDays, isWorkingDay, isoDate, weekStartOf } from '../src/modules/time/calc.js';

const db = new PrismaClient();
const DEMO_SLUG = 'halcyon-demo';
const DOMAIN = 'halcyon.example';
const today = startOfDay();
const day = (n: number) => addDays(today, n);
const ago = (days: number, hours = 0) => new Date(Date.now() - days * 86_400_000 - hours * 3_600_000);

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed demo data in production.');

  // Remove the previous demo tenant. Children go first, in dependency order: a single
  // cascading delete of the organisation trips over rows that are both cascaded
  // (task → workflow) and nulled (task → assignee) in the same statement.
  const old = await db.organization.findUnique({ where: { slug: DEMO_SLUG }, select: { id: true } });
  if (old) {
    const where = { organizationId: old.id };
    await db.$transaction([
      db.document.deleteMany({ where }),
      db.knowledgeItem.deleteMany({ where }),
      db.responsibility.deleteMany({ where }),
      db.transitionCase.deleteMany({ where }), // cascades to workflows, tasks and dependencies
      db.workflowTemplate.deleteMany({ where }),
      db.notification.deleteMany({ where }),
      db.activityLog.deleteMany({ where }),
      db.aIConversation.deleteMany({ where }),
      db.policyDocument.deleteMany({ where }), // acknowledgements go with it
      db.workLocation.deleteMany({ where }),
      db.statutoryRule.deleteMany({ where }),
      db.taxDeclaration.deleteMany({ where }),
      db.statutoryId.deleteMany({ where }),
      db.taxCertificate.deleteMany({ where }),
      db.resignation.deleteMany({ where }),
      db.ticket.deleteMany({ where }),
      db.expenseClaim.deleteMany({ where }),
      db.goal.deleteMany({ where }),
      db.reviewCycle.deleteMany({ where }), // reviews go with it
      db.finalSettlement.deleteMany({ where }),
      db.payrollRun.deleteMany({ where }), // payslips go with it
      db.payAdjustment.deleteMany({ where }),
      db.loan.deleteMany({ where }),
      db.salaryStructure.deleteMany({ where }),
      db.timesheet.deleteMany({ where }), // entries go with it, which frees the projects
      db.project.deleteMany({ where }),
      db.leaveLedgerEntry.deleteMany({ where }),
      db.leaveRequest.deleteMany({ where }),
      db.leaveType.deleteMany({ where }),
      db.holiday.deleteMany({ where }),
      db.attendanceRegularisation.deleteMany({ where }),
      db.attendanceDay.deleteMany({ where }),
      db.accessGrant.deleteMany({ where }),
      db.asset.deleteMany({ where }),
      db.user.deleteMany({ where }),
      db.employee.deleteMany({ where }),
      db.organization.delete({ where: { id: old.id } }),
    ]);
  }
  const org = await db.organization.create({
    data: { name: 'Halcyon Dynamics', slug: DEMO_SLUG, isDemo: true },
  });
  const organizationId = org.id;

  // ── Departments ──
  const deptNames = {
    ENG: 'Engineering', PRD: 'Product', HR: 'People Operations', IT: 'IT Operations',
    SEC: 'Security', SAL: 'Sales', FIN: 'Finance',
  } as const;
  type DeptCode = keyof typeof deptNames;
  const dept = {} as Record<DeptCode, string>;
  for (const [code, name] of Object.entries(deptNames)) {
    dept[code as DeptCode] = (await db.department.create({ data: { organizationId, code, name } })).id;
  }

  // ── What everyone in a department needs, whatever their role ──
  const deptReqs: [DeptCode, 'ACCESS' | 'TRAINING', string][] = [
    ['ENG', 'ACCESS', 'Engineering wiki'], ['ENG', 'TRAINING', 'Engineering handbook'],
    ['PRD', 'ACCESS', 'Product wiki'], ['PRD', 'TRAINING', 'Product discovery playbook'],
    ['SAL', 'TRAINING', 'Data privacy for customer data'],
    ['SEC', 'TRAINING', 'Incident response'],
    ['FIN', 'TRAINING', 'Financial controls'],
  ];
  await db.departmentRequirement.createMany({ data: deptReqs.map(([code, kind, name]) => ({ departmentId: dept[code], kind, name })) });

  // ── Job roles with requirements ──
  const roleDefs: { title: string; dept: DeptCode; level: string; access: string[]; equipment: string[]; training: string[] }[] = [
    { title: 'Software Engineer', dept: 'ENG', level: 'IC2', access: ['GitHub', 'AWS (developer)', 'Jira', 'Slack'], equipment: ['MacBook Pro 14"'], training: ['Secure coding basics', 'Engineering handbook'] },
    { title: 'Senior Software Engineer', dept: 'ENG', level: 'IC3', access: ['GitHub', 'AWS (developer)', 'AWS (production read)', 'Jira', 'PagerDuty', 'Slack'], equipment: ['MacBook Pro 16"'], training: ['Secure coding basics', 'Incident response'] },
    { title: 'Engineering Manager', dept: 'ENG', level: 'M1', access: ['GitHub', 'Jira', 'PagerDuty', 'HRIS (manager)', 'Slack'], equipment: ['MacBook Pro 14"'], training: ['Manager essentials', 'Incident response'] },
    { title: 'Product Manager', dept: 'PRD', level: 'IC3', access: ['Jira', 'Figma (viewer)', 'Amplitude', 'Slack'], equipment: ['MacBook Air'], training: ['Product discovery playbook'] },
    { title: 'Product Designer', dept: 'PRD', level: 'IC2', access: ['Figma (editor)', 'Jira', 'Slack'], equipment: ['MacBook Pro 14"', 'External display'], training: ['Design system onboarding'] },
    { title: 'Account Executive', dept: 'SAL', level: 'IC2', access: ['Salesforce', 'Gong', 'Slack'], equipment: ['MacBook Air', 'Headset'], training: ['Sales methodology', 'Data privacy for customer data'] },
    { title: 'Security Analyst', dept: 'SEC', level: 'IC2', access: ['SIEM', 'AWS (security audit)', 'Okta (admin read)', 'Slack'], equipment: ['MacBook Pro 14"', 'Hardware security key'], training: ['Incident response', 'Security operations runbook'] },
    { title: 'Finance Analyst', dept: 'FIN', level: 'IC2', access: ['NetSuite', 'Expensify (admin)', 'Slack'], equipment: ['MacBook Air'], training: ['Financial controls'] },
  ];
  const role: Record<string, string> = {};
  for (const r of roleDefs) {
    role[r.title] = (
      await db.role.create({
        data: {
          organizationId, title: r.title, level: r.level, departmentId: dept[r.dept],
          requirements: {
            create: [
              ...r.access.map((name) => ({ kind: 'ACCESS' as const, name })),
              ...r.equipment.map((name) => ({ kind: 'EQUIPMENT' as const, name })),
              ...r.training.map((name) => ({ kind: 'TRAINING' as const, name })),
            ],
          },
        },
      })
    ).id;
  }

  // ── Employees ──
  type Emp = {
    key: string; name: string; title: string; dept: DeptCode; role?: string; manager?: string; location: string;
    mode?: 'ONSITE' | 'HYBRID' | 'REMOTE'; type?: 'FULL_TIME' | 'CONTRACT' | 'INTERN' | 'PART_TIME';
    joined: Date; status?: 'PRE_JOINING' | 'ACTIVE' | 'ON_NOTICE'; lastDay?: Date; skills?: string[];
    login?: 'ADMIN' | 'HR' | 'MANAGER' | 'IT' | 'SECURITY' | 'EMPLOYEE' | 'PAYROLL';
  };
  const yearsAgo = (y: number, extraDays = 0) => day(-Math.round(y * 365) - extraDays);
  const people: Emp[] = [
    { key: 'meera', name: 'Meera Nair', title: 'Chief Operating Officer', dept: 'HR', location: 'Bengaluru', joined: yearsAgo(6), login: 'ADMIN', skills: ['Operations', 'Strategy'] },
    { key: 'ananya', name: 'Ananya Krishnan', title: 'People Operations Lead', dept: 'HR', manager: 'meera', location: 'Bengaluru', joined: yearsAgo(4, 40), login: 'HR', skills: ['Onboarding', 'Employee relations'] },
    { key: 'farah', name: 'Farah Sheikh', title: 'HR Business Partner', dept: 'HR', manager: 'ananya', location: 'Pune', joined: yearsAgo(2, 12), login: 'HR', skills: ['Talent', 'Policy'] },
    { key: 'vikram', name: 'Vikram Desai', title: 'Engineering Director', dept: 'ENG', manager: 'meera', location: 'Bengaluru', joined: yearsAgo(5, 90), login: 'MANAGER', skills: ['Architecture', 'Leadership'] },
    { key: 'aditi', name: 'Aditi Rao', title: 'Engineering Manager', dept: 'ENG', role: 'Engineering Manager', manager: 'vikram', location: 'Bengaluru', joined: yearsAgo(3, 20), login: 'MANAGER', skills: ['Platform', 'People management'] },
    { key: 'dev', name: 'Dev Malhotra', title: 'Staff Engineer', dept: 'ENG', role: 'Senior Software Engineer', manager: 'vikram', location: 'Bengaluru', joined: yearsAgo(4, 200), status: 'ON_NOTICE', lastDay: day(9), login: 'EMPLOYEE', skills: ['Payments', 'Go', 'Kubernetes', 'Incident response'] },
    { key: 'sana', name: 'Sana Qureshi', title: 'Senior Backend Engineer', dept: 'ENG', role: 'Senior Software Engineer', manager: 'vikram', location: 'Remote', mode: 'REMOTE', joined: yearsAgo(2, 150), skills: ['Go', 'PostgreSQL', 'Payments'] },
    { key: 'rahul', name: 'Rahul Bose', title: 'Platform Engineer', dept: 'ENG', role: 'Software Engineer', manager: 'aditi', location: 'Pune', joined: yearsAgo(2, 30), skills: ['CI/CD', 'Terraform', 'AWS'] },
    { key: 'isha', name: 'Isha Pillai', title: 'Frontend Engineer', dept: 'ENG', role: 'Software Engineer', manager: 'aditi', location: 'Bengaluru', joined: day(-64), skills: ['React', 'TypeScript', 'Accessibility'] },
    { key: 'tenzin', name: 'Tenzin Dorji', title: 'Site Reliability Engineer', dept: 'ENG', role: 'Senior Software Engineer', manager: 'aditi', location: 'Remote', mode: 'REMOTE', joined: day(-38), skills: ['Kubernetes', 'Observability', 'On-call'] },
    { key: 'priya', name: 'Priya Raman', title: 'Head of Product', dept: 'PRD', manager: 'meera', location: 'Bengaluru', joined: yearsAgo(3, 300), login: 'MANAGER', skills: ['Product strategy'] },
    { key: 'neel', name: 'Neel Joshi', title: 'Product Manager', dept: 'PRD', role: 'Product Manager', manager: 'priya', location: 'Pune', joined: yearsAgo(1, 210), skills: ['Roadmapping', 'Analytics'] },
    { key: 'lakshmi', name: 'Lakshmi Menon', title: 'Product Designer', dept: 'PRD', role: 'Product Designer', manager: 'priya', location: 'Chennai', joined: yearsAgo(1, 80), skills: ['Design systems', 'Prototyping', 'CSS'] },
    { key: 'arjun', name: 'Arjun Kapoor', title: 'Sales Director', dept: 'SAL', manager: 'meera', location: 'Singapore', joined: yearsAgo(4, 10), login: 'MANAGER', skills: ['Enterprise sales'] },
    { key: 'zoya', name: 'Zoya Fernandes', title: 'Senior Account Executive', dept: 'SAL', role: 'Account Executive', manager: 'arjun', location: 'Singapore', joined: yearsAgo(3, 45), status: 'ON_NOTICE', lastDay: day(21), skills: ['Retail accounts', 'Negotiation'] },
    { key: 'manish', name: 'Manish Tiwari', title: 'Sales Operations Analyst', dept: 'SAL', manager: 'arjun', location: 'Pune', joined: yearsAgo(1, 20), skills: ['Salesforce', 'Forecasting'] },
    { key: 'gaurav', name: 'Gaurav Sinha', title: 'Finance Controller', dept: 'FIN', manager: 'meera', location: 'Bengaluru', mode: 'ONSITE', joined: yearsAgo(5, 5), login: 'PAYROLL', skills: ['Financial close', 'Compliance'] },
    { key: 'karthik', name: 'Karthik Iyer', title: 'IT Operations Lead', dept: 'IT', manager: 'meera', location: 'Bengaluru', mode: 'ONSITE', joined: yearsAgo(3, 120), login: 'IT', skills: ['Identity', 'Device management'] },
    { key: 'harsh', name: 'Harsh Vardhan', title: 'IT Support Engineer', dept: 'IT', manager: 'karthik', location: 'Pune', mode: 'ONSITE', type: 'CONTRACT', joined: day(-140), skills: ['Helpdesk', 'macOS'] },
    { key: 'nisha', name: 'Nisha Verma', title: 'Security Lead', dept: 'SEC', manager: 'meera', location: 'Remote', mode: 'REMOTE', joined: yearsAgo(2, 260), login: 'SECURITY', skills: ['Access governance', 'Incident response'] },
    // Joiners
    { key: 'aarav', name: 'Aarav Shetty', title: 'Backend Engineer', dept: 'ENG', role: 'Software Engineer', manager: 'aditi', location: 'Bengaluru', joined: day(12), status: 'PRE_JOINING', login: 'EMPLOYEE', skills: ['Go', 'gRPC'] },
    { key: 'mira', name: 'Mira Thomas', title: 'Product Analyst', dept: 'PRD', role: 'Product Manager', manager: 'priya', location: 'Remote', mode: 'REMOTE', joined: day(3), status: 'PRE_JOINING', skills: ['SQL', 'Experimentation'] },
    { key: 'kabir', name: 'Kabir Anand', title: 'Account Executive', dept: 'SAL', role: 'Account Executive', manager: 'arjun', location: 'Singapore', joined: day(6), status: 'PRE_JOINING' },
    { key: 'diya', name: 'Diya Banerjee', title: 'Frontend Engineer', dept: 'ENG', role: 'Software Engineer', manager: 'aditi', location: 'Pune', joined: day(2), status: 'PRE_JOINING', login: 'EMPLOYEE', skills: ['React', 'TypeScript'] },
    { key: 'yash', name: 'Yash Kulkarni', title: 'Security Analyst', dept: 'SEC', role: 'Security Analyst', manager: 'nisha', location: 'Chennai', joined: day(20), status: 'PRE_JOINING', type: 'FULL_TIME' },
  ];

  const emailOf = (name: string) => `${name.toLowerCase().replace(/\s+/g, '.')}@${DOMAIN}`;
  const emp: Record<string, string> = {};
  const user: Record<string, string> = {};
  const nameOf: Record<string, string> = {};
  const passwordHash = await hashPassword(process.env.SEED_PASSWORD ?? 'Nexora@2026');

  for (const [i, p] of people.entries()) {
    const created = await db.employee.create({
      data: {
        organizationId, isDemo: true,
        employeeCode: `HD-${String(1001 + i)}`,
        fullName: p.name, email: emailOf(p.name), jobTitle: p.title,
        departmentId: dept[p.dept], roleId: p.role ? role[p.role] : null,
        managerId: p.manager ? emp[p.manager] : null,
        employmentType: p.type ?? 'FULL_TIME', location: p.location, workMode: p.mode ?? 'HYBRID',
        joiningDate: p.joined, lastWorkingDay: p.lastDay ?? null, status: p.status ?? 'ACTIVE',
        skills: p.skills ?? [],
      },
    });
    emp[p.key] = created.id;
    nameOf[p.key] = p.name;
    if (p.login) {
      user[p.key] = (
        await db.user.create({
          data: { organizationId, email: emailOf(p.name), name: p.name, passwordHash, systemRole: p.login, employeeId: created.id },
        })
      ).id;
    }
  }
  const heads: [DeptCode, string][] = [['ENG', 'vikram'], ['PRD', 'priya'], ['HR', 'ananya'], ['IT', 'karthik'], ['SEC', 'nisha'], ['SAL', 'arjun'], ['FIN', 'gaurav']];
  for (const [code, key] of heads) await db.department.update({ where: { id: dept[code] }, data: { headId: emp[key] } });

  // ── Workflow templates ──
  type TT = { key: string; title: string; owner: TaskOwnerRole; offset: number; critical?: boolean; evidence?: boolean; approval?: boolean; deps?: string[]; desc?: string; gate?: 'RESPONSIBILITY_PLAN' | 'HANDOVER_VALIDATION' | 'ACCESS_REVIEW' | 'ACCESS_CHANGES' | 'ASSET_RETURN' | 'DETAILS_SUBMITTED' | 'DETAILS_VERIFIED' | 'KNOWLEDGE_CAPTURED' | 'SALARY_SET' };
  async function createTemplate(name: string, transitionType: 'ONBOARDING' | 'INTERNAL' | 'OFFBOARDING', description: string, tasks: TT[]) {
    const template = await db.workflowTemplate.create({ data: { organizationId, name, description, transitionType } });
    const ids = new Map<string, string>();
    for (const [i, t] of tasks.entries()) {
      const created = await db.workflowTemplateTask.create({
        data: {
          templateId: template.id, title: t.title, description: t.desc, ownerRole: t.owner, dueOffsetDays: t.offset,
          isCritical: !!t.critical, priority: t.critical ? 'HIGH' : 'MEDIUM',
          requiresEvidence: !!t.evidence, requiresApproval: !!t.approval, gate: t.gate ?? 'NONE', sortOrder: i,
        },
      });
      ids.set(t.key, created.id);
    }
    const deps = tasks.flatMap((t) => (t.deps ?? []).map((d) => ({ taskId: ids.get(t.key)!, dependsOnTaskId: ids.get(d)! })));
    await db.templateTaskDependency.createMany({ data: deps });
    return template.id;
  }

  const onboardingTpl = await createTemplate('Standard onboarding', 'ONBOARDING', 'Default joiner workflow across HR, IT, Security, the manager and the new employee.', [
    { key: 'hr_profile', title: 'Complete employee profile', owner: 'HR', offset: -10, critical: true },
    { key: 'emp_profile', title: 'Complete personal profile', owner: 'EMPLOYEE', offset: -7 },
    { key: 'emp_docs', title: 'Submit identity and employment documents', owner: 'EMPLOYEE', offset: -7, critical: true, gate: 'DETAILS_SUBMITTED', desc: 'Enter your Aadhaar, PAN, bank account, address and phone details, and attach proof where asked.' },
    { key: 'hr_docs', title: 'Verify submitted documents', owner: 'HR', offset: -5, critical: true, deps: ['emp_docs'], gate: 'DETAILS_VERIFIED', desc: 'Check each detail against its proof document, then verify it or send it back.' },
    { key: 'it_account', title: 'Create directory account', owner: 'IT', offset: -5, critical: true, deps: ['hr_profile'] },
    { key: 'mgr_mentor', title: 'Assign a mentor', owner: 'MANAGER', offset: -5 },
    { key: 'it_laptop', title: 'Prepare and ship laptop', owner: 'IT', offset: -4, critical: true, desc: 'Image the device, enrol it in device management and ship it to the employee.' },
    { key: 'it_email', title: 'Configure email and calendar', owner: 'IT', offset: -4, deps: ['it_account'] },
    { key: 'sec_access', title: 'Review requested system access', owner: 'SECURITY', offset: -3, critical: true, desc: 'Confirm requested access matches the role requirements before provisioning.' },
    { key: 'hr_records', title: 'Prepare payroll and employee records', owner: 'HR', offset: -3, deps: ['hr_docs'] },
    { key: 'it_mfa', title: 'Enable multi-factor authentication', owner: 'IT', offset: -2, critical: true, deps: ['it_account'] },
    { key: 'mgr_plan', title: 'Prepare first-week plan', owner: 'MANAGER', offset: -2, critical: true },
    { key: 'it_systems', title: 'Provision required systems', owner: 'IT', offset: -1, critical: true, deps: ['it_account', 'sec_access'] },
    { key: 'mgr_intro', title: 'Schedule team introduction', owner: 'MANAGER', offset: -1 },
    { key: 'emp_guide', title: 'Read the welcome guide', owner: 'EMPLOYEE', offset: -1 },
    { key: 'sec_policy', title: 'Confirm policy acknowledgement', owner: 'SECURITY', offset: 1 },
    { key: 'sec_awareness', title: 'Security awareness briefing', owner: 'SECURITY', offset: 2 },
    { key: 'mgr_resp', title: 'Assign initial responsibilities', owner: 'MANAGER', offset: 3 },
    { key: 'emp_training', title: 'Complete required training', owner: 'EMPLOYEE', offset: 5 },
    { key: 'pay_salary', title: 'Set salary', owner: 'PAYROLL', offset: -3, gate: 'SALARY_SET', desc: 'Record the salary from the offer under Payroll, Salaries. Without it the employee is left out of the first payroll.' },
  ]);

  const internalTpl = await createTemplate('Internal transition', 'INTERNAL', 'Role, department, location or manager change for a current employee.', [
    { key: 'mgr_handover', title: 'Confirm responsibility handover plan', owner: 'MANAGER', offset: -5, critical: true, gate: 'RESPONSIBILITY_PLAN', desc: 'Decide what happens to each responsibility that is moving: transfer, split, team, or leave unassigned.' },
    { key: 'hr_letter', title: 'Issue role change letter', owner: 'HR', offset: -3 },
    { key: 'sec_review', title: 'Review access changes', owner: 'SECURITY', offset: -2, critical: true, gate: 'ACCESS_REVIEW', desc: 'Decide which access is granted and which is removed. Nothing changes until every entry has a decision.' },
    { key: 'mgr_goals', title: 'Role briefing and goals', owner: 'MANAGER', offset: -2, critical: true },
    { key: 'it_access', title: 'Apply approved access changes', owner: 'IT', offset: 0, critical: true, deps: ['sec_review'], gate: 'ACCESS_CHANGES', desc: 'Make each decided change in the real system, then confirm it here.' },
    { key: 'hr_records', title: 'Update employee records', owner: 'HR', offset: 0, critical: true },
    { key: 'emp_training', title: 'Complete role-specific training', owner: 'EMPLOYEE', offset: 10 },
    { key: 'pay_review', title: 'Review salary', owner: 'PAYROLL', offset: 0, gate: 'SALARY_SET', desc: 'Record the salary that applies after this move under Payroll, Salaries, with the date it starts. Record it even when the amount stays the same, so the review is on file.' },
  ]);

  const offboardingTpl = await createTemplate('Standard offboarding', 'OFFBOARDING', 'Departure workflow covering handover, knowledge capture, access review and asset recovery.', [
    { key: 'hr_confirm', title: 'Confirm departure details and last working day', owner: 'HR', offset: -14, critical: true },
    { key: 'mgr_resp', title: 'Identify responsibilities and successors', owner: 'MANAGER', offset: -12, critical: true, gate: 'RESPONSIBILITY_PLAN', desc: 'Give every responsibility a plan: transfer, split, team, or leave unassigned.' },
    { key: 'emp_knowledge', title: 'Capture knowledge for handover', owner: 'EMPLOYEE', offset: -7, critical: true, deps: ['mgr_resp'], gate: 'KNOWLEDGE_CAPTURED', desc: 'Document anything only you know. Each item is structured, then you review and approve it.' },
    { key: 'suc_validate', title: 'Validate handover with successor', owner: 'SUCCESSOR', offset: -3, critical: true, deps: ['emp_knowledge'], gate: 'HANDOVER_VALIDATION', desc: 'Each responsibility must be validated by whoever takes it on.' },
    { key: 'hr_exit', title: 'Conduct exit interview', owner: 'HR', offset: -2 },
    { key: 'sec_review', title: 'Review access for revocation', owner: 'SECURITY', offset: -2, critical: true, gate: 'ACCESS_REVIEW', desc: 'Decide, entry by entry, what is revoked and what (if anything) is retained.' },
    { key: 'it_revoke', title: 'Revoke access on last working day', owner: 'IT', offset: 0, critical: true, deps: ['sec_review'], gate: 'ACCESS_CHANGES', desc: 'Revoke only what the access review lists, in the real system, then confirm each one here.' },
    { key: 'it_assets', title: 'Recover laptop and assets', owner: 'IT', offset: 0, critical: true, gate: 'ASSET_RETURN', desc: 'Mark each asset as returned (or written off) once you have it.' },
    { key: 'hr_settle', title: 'Final settlement and documents', owner: 'HR', offset: 5, deps: ['it_assets'] },
  ]);

  // ── Transition cases ──
  type TaskPatch = Partial<Record<string, { status: TaskStatus; blockedReason?: string; assignee?: string }>>;
  async function createCase(args: {
    employee: string; type: 'ONBOARDING' | 'INTERNAL' | 'OFFBOARDING'; templateId: string; targetDate: Date;
    status: 'ACTIVE' | 'PENDING_APPROVAL' | 'COMPLETED'; createdDaysAgo: number; managerKey: string;
    extra?: Prisma.TransitionCaseUncheckedCreateInput | object; done?: string[]; patch?: TaskPatch; allDone?: boolean;
  }) {
    return db.$transaction(async (tx) => {
      const live = args.status !== 'PENDING_APPROVAL';
      const c = await tx.transitionCase.create({
        data: {
          organizationId, isDemo: true, type: args.type, status: args.status, employeeId: emp[args.employee]!,
          targetDate: args.targetDate, createdById: user.ananya, createdAt: ago(args.createdDaysAgo),
          approvedById: live ? user.meera : null, approvedAt: live ? ago(args.createdDaysAgo - 1) : null,
          completedAt: args.status === 'COMPLETED' ? args.targetDate : null,
          ...args.extra,
        },
      });
      if (args.type === 'ONBOARDING') {
        const e = await tx.employee.findUniqueOrThrow({ where: { id: emp[args.employee]! }, select: { role: { select: { requirements: true } } } });
        await tx.caseRequirement.createMany({ data: (e.role?.requirements ?? []).map((r) => ({ transitionCaseId: c.id, kind: r.kind, name: r.name })) });
      }
      const owners = await resolveOwners(tx, { organizationId, employeeId: emp[args.employee]!, managerEmployeeId: emp[args.managerKey]!, preferredHrUserId: user.ananya });
      const wf = await instantiateWorkflow(tx, { transitionCaseId: c.id, templateId: args.templateId, targetDate: args.targetDate, owners });
      if (live) {
        await tx.workflow.update({
          where: { id: wf.id },
          data: { status: args.status === 'COMPLETED' ? 'COMPLETED' : 'ACTIVE', activatedAt: ago(args.createdDaysAgo - 1) },
        });
      }
      const tasks = await tx.workflowTask.findMany({ where: { workflowId: wf.id } });
      for (const t of tasks) {
        const patch = args.patch?.[t.title];
        const done = args.allDone || args.done?.includes(t.title);
        if (!patch && !done) continue;
        const status = patch?.status ?? 'COMPLETED';
        await tx.workflowTask.update({
          where: { id: t.id },
          data: {
            status,
            blockedReason: patch?.blockedReason,
            assigneeId: patch?.assignee ? user[patch.assignee] : undefined,
            completedAt: status === 'COMPLETED' ? new Date(Math.min(t.dueDate.getTime(), ago(1).getTime())) : null,
            completedById: status === 'COMPLETED' ? t.assigneeId : null,
          },
        });
      }
      return c.id;
    });
  }

  const T = {
    hrProfile: 'Complete employee profile', empProfile: 'Complete personal profile', empDocs: 'Submit identity and employment documents',
    hrDocs: 'Verify submitted documents', itAccount: 'Create directory account', mentor: 'Assign a mentor', laptop: 'Prepare and ship laptop',
    email: 'Configure email and calendar', secAccess: 'Review requested system access', hrRecords: 'Prepare payroll and employee records',
    mfa: 'Enable multi-factor authentication', plan: 'Prepare first-week plan', systems: 'Provision required systems', intro: 'Schedule team introduction',
  };
  const preStart = [T.hrProfile, T.empProfile, T.empDocs, T.hrDocs, T.itAccount, T.mentor, T.laptop, T.email, T.secAccess, T.hrRecords, T.mfa, T.plan, T.systems];

  const caseAarav = await createCase({
    employee: 'aarav', type: 'ONBOARDING', templateId: onboardingTpl, targetDate: day(12), status: 'ACTIVE', createdDaysAgo: 6, managerKey: 'aditi',
    done: [T.hrProfile, T.empProfile], patch: { [T.empDocs]: { status: 'IN_PROGRESS' } },
  });
  const caseMira = await createCase({
    employee: 'mira', type: 'ONBOARDING', templateId: onboardingTpl, targetDate: day(3), status: 'ACTIVE', createdDaysAgo: 15, managerKey: 'priya',
    done: preStart.filter((t) => t !== T.laptop),
    patch: { [T.laptop]: { status: 'BLOCKED', blockedReason: 'Laptop shipment is held at customs; the courier has not given a new delivery date.' } },
  });
  const caseKabir = await createCase({
    employee: 'kabir', type: 'ONBOARDING', templateId: onboardingTpl, targetDate: day(6), status: 'ACTIVE', createdDaysAgo: 11, managerKey: 'arjun',
    done: [T.hrProfile, T.empProfile, T.itAccount], patch: { [T.mentor]: { status: 'IN_PROGRESS' } },
  });
  const caseDiya = await createCase({
    employee: 'diya', type: 'ONBOARDING', templateId: onboardingTpl, targetDate: day(2), status: 'ACTIVE', createdDaysAgo: 18, managerKey: 'aditi',
    done: preStart,
    extra: {
      mentorId: emp.isha,
      firstDayPlan: [
        { time: '09:30', title: 'Welcome and laptop setup with IT' },
        { time: '11:00', title: 'Meet your manager, Aditi Rao' },
        { time: '12:30', title: 'Team lunch' },
        { time: '14:00', title: 'Codebase walkthrough with your mentor' },
        { time: '16:00', title: 'Security awareness briefing' },
      ],
    },
  });
  const caseYash = await createCase({
    employee: 'yash', type: 'ONBOARDING', templateId: onboardingTpl, targetDate: day(20), status: 'PENDING_APPROVAL', createdDaysAgo: 1, managerKey: 'nisha',
  });
  for (const [key, daysAgo] of [['isha', 64], ['tenzin', 38]] as const) {
    await createCase({
      employee: key, type: 'ONBOARDING', templateId: onboardingTpl, targetDate: day(-daysAgo), status: 'COMPLETED', createdDaysAgo: daysAgo + 16, managerKey: 'aditi', allDone: true,
      extra: { readyAt: ago(daysAgo + 2) },
    });
  }

  const caseRahul = await createCase({
    employee: 'rahul', type: 'INTERNAL', templateId: internalTpl, targetDate: day(8), status: 'ACTIVE', createdDaysAgo: 7, managerKey: 'aditi',
    extra: {
      internalKind: 'PROMOTION', notes: 'Promotion following the H1 performance cycle.',
      fromRoleId: role['Software Engineer'], fromJobTitle: 'Platform Engineer', fromDepartmentId: dept.ENG, fromManagerId: emp.aditi, fromLocation: 'Pune', fromWorkMode: 'HYBRID',
      toRoleId: role['Senior Software Engineer'], toJobTitle: 'Senior Platform Engineer', toDepartmentId: dept.ENG, toManagerId: emp.aditi, toLocation: 'Pune', toWorkMode: 'HYBRID',
    },
    done: ['Confirm responsibility handover plan', 'Issue role change letter'],
    patch: { 'Review access changes': { status: 'IN_PROGRESS' } },
  });
  const caseLakshmi = await createCase({
    employee: 'lakshmi', type: 'INTERNAL', templateId: internalTpl, targetDate: day(18), status: 'PENDING_APPROVAL', createdDaysAgo: 2, managerKey: 'aditi',
    extra: {
      internalKind: 'DEPARTMENT_CHANGE', notes: 'Moving to Engineering as a design engineer on the platform UI team.',
      fromRoleId: role['Product Designer'], fromJobTitle: 'Product Designer', fromDepartmentId: dept.PRD, fromManagerId: emp.priya, fromLocation: 'Bengaluru', fromWorkMode: 'HYBRID',
      toRoleId: role['Software Engineer'], toJobTitle: 'Design Engineer', toDepartmentId: dept.ENG, toManagerId: emp.aditi, toLocation: 'Bengaluru', toWorkMode: 'HYBRID',
    },
  });

  const caseDev = await createCase({
    employee: 'dev', type: 'OFFBOARDING', templateId: offboardingTpl, targetDate: day(9), status: 'ACTIVE', createdDaysAgo: 8, managerKey: 'vikram',
    extra: { departureType: 'RESIGNATION' },
    done: ['Confirm departure details and last working day'],
    patch: { 'Identify responsibilities and successors': { status: 'IN_PROGRESS' }, 'Validate handover with successor': { status: 'PENDING', assignee: undefined } },
  });
  const caseZoya = await createCase({
    employee: 'zoya', type: 'OFFBOARDING', templateId: offboardingTpl, targetDate: day(21), status: 'ACTIVE', createdDaysAgo: 4, managerKey: 'arjun',
    extra: { departureType: 'RESIGNATION' },
    done: ['Confirm departure details and last working day'],
  });

  // ── Responsibilities ──
  type Resp = { name: string; owner?: string; successor?: string; dept: DeptCode; priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'; freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'AD_HOC'; systems?: string[]; projects?: string[]; caseId?: string; handover?: 'IN_PROGRESS' | 'HANDED_OVER'; needsDoc?: boolean; desc: string };
  const responsibilities: Resp[] = [
    { name: 'Payments service on-call lead', owner: 'dev', dept: 'ENG', priority: 'CRITICAL', freq: 'WEEKLY', systems: ['PagerDuty', 'Payments API'], projects: ['Payments platform'], caseId: caseDev, needsDoc: true, desc: 'Primary escalation point for payment incidents and weekly on-call rota owner.' },
    { name: 'Production deployment approvals', owner: 'dev', dept: 'ENG', priority: 'HIGH', freq: 'DAILY', systems: ['GitHub', 'ArgoCD'], caseId: caseDev, desc: 'Final approver for production releases of the payments services.' },
    { name: 'CloudNine hosting vendor relationship', owner: 'dev', successor: 'sana', dept: 'ENG', priority: 'HIGH', freq: 'QUARTERLY', systems: ['CloudNine console'], caseId: caseDev, handover: 'IN_PROGRESS', desc: 'Quarterly service reviews and escalation contact for the hosting vendor.' },
    { name: 'Quarterly infrastructure cost review', owner: 'dev', successor: 'tenzin', dept: 'ENG', priority: 'MEDIUM', freq: 'QUARTERLY', systems: ['AWS Cost Explorer'], caseId: caseDev, handover: 'IN_PROGRESS', desc: 'Reviews cloud spend with Finance and proposes savings.' },
    { name: 'Key account: Orbit Retail', owner: 'zoya', dept: 'SAL', priority: 'HIGH', freq: 'WEEKLY', systems: ['Salesforce'], projects: ['Orbit Retail renewal'], caseId: caseZoya, desc: 'Owner of the Orbit Retail relationship, including the renewal due next quarter.' },
    { name: 'Weekly pipeline forecast', owner: 'zoya', successor: 'manish', dept: 'SAL', priority: 'MEDIUM', freq: 'WEEKLY', systems: ['Salesforce'], caseId: caseZoya, desc: 'Compiles the APAC pipeline forecast every Monday.' },
    { name: 'CI pipeline maintenance', owner: 'rahul', successor: 'tenzin', dept: 'ENG', priority: 'HIGH', freq: 'WEEKLY', systems: ['GitHub Actions', 'Terraform'], caseId: caseRahul, handover: 'IN_PROGRESS', desc: 'Keeps build pipelines healthy and runners patched.' },
    { name: 'API gateway ownership', owner: 'sana', dept: 'ENG', priority: 'HIGH', freq: 'AD_HOC', systems: ['Kong', 'AWS'], desc: 'Owns configuration and upgrades of the API gateway.' },
    { name: 'Month-end financial close', owner: 'gaurav', dept: 'FIN', priority: 'CRITICAL', freq: 'MONTHLY', systems: ['NetSuite'], desc: 'Runs the monthly close and signs off the ledgers.' },
    { name: 'Device inventory and renewals', owner: 'karthik', dept: 'IT', priority: 'MEDIUM', freq: 'MONTHLY', systems: ['Device management'], desc: 'Tracks laptops, renewals and spares.' },
    { name: 'Quarterly access review', owner: 'nisha', dept: 'SEC', priority: 'HIGH', freq: 'QUARTERLY', systems: ['Okta', 'AWS IAM'], desc: 'Reviews privileged access across all systems each quarter.' },
    { name: 'Customer incident communications rota', dept: 'ENG', priority: 'HIGH', freq: 'AD_HOC', systems: ['Statuspage'], needsDoc: true, desc: 'Publishes customer updates during incidents. Currently has no owner.' },
  ];
  const respId: Record<string, string> = {};
  for (const r of responsibilities) {
    respId[r.name] = (
      await db.responsibility.create({
        data: {
          organizationId, isDemo: true, name: r.name, description: r.desc, ownerId: r.owner ? emp[r.owner] : null,
          proposedSuccessorId: r.successor ? emp[r.successor] : null, departmentId: dept[r.dept], priority: r.priority, frequency: r.freq,
          associatedSystems: r.systems ?? [], associatedProjects: r.projects ?? [], transitionCaseId: r.caseId ?? null,
          handoverStatus: r.handover ?? 'NOT_STARTED', needsDocumentation: !!r.needsDoc,
          transferPlan: r.successor && r.caseId ? 'TRANSFER' : 'UNDECIDED',
          successors: r.successor && r.caseId ? { create: [{ employeeId: emp[r.successor]! }] } : undefined,
        },
      })
    ).id;
  }

  // ── Personal details (fictional values, encrypted exactly as real ones would be) ──
  type DetailSeed = { kind: 'AADHAAR' | 'PAN' | 'BANK_ACCOUNT' | 'ADDRESS' | 'PHONE'; stored: object; masked: Record<string, string> };
  const sampleDetails = (n: number, city: string, state: string, name: string): DetailSeed[] => [
    { kind: 'AADHAAR', stored: { last4: String(4100 + n) }, masked: { number: `XXXX XXXX ${4100 + n}` } },
    { kind: 'PAN', stored: { number: `ABCPK${1200 + n}F` }, masked: { number: `AB••••••${String(1200 + n).slice(-1)}F` } },
    { kind: 'BANK_ACCOUNT', stored: { holderName: name, accountNumber: `50100${200300 + n}`, ifsc: 'HDFC0001234', bankName: 'HDFC Bank' }, masked: { holderName: name, accountNumber: `•••• ${String(200300 + n).slice(-4)}`, ifsc: 'HDFC0001234', bankName: 'HDFC Bank' } },
    { kind: 'ADDRESS', stored: { current: `Flat ${n}, Lakeview Residency, MG Road`, city, state, pincode: '560001' }, masked: { city, state, pincode: '560•••' } },
    { kind: 'PHONE', stored: { mobile: `98450${10000 + n}`, emergencyName: 'R. Banerjee', emergencyRelation: 'Parent', emergencyPhone: `98860${20000 + n}` }, masked: { mobile: `••••••• ${String(10000 + n).slice(-3)}`, emergencyName: 'R. Banerjee', emergencyPhone: `••••••• ${String(20000 + n).slice(-3)}` } },
  ];
  const seedDetails = (key: string, rows: DetailSeed[], status: 'SUBMITTED' | 'VERIFIED') =>
    db.employeeDetail.createMany({
      data: rows.map((d) => ({
        organizationId, isDemo: true, employeeId: emp[key]!, kind: d.kind, status, dataEncrypted: encryptJson(d.stored), masked: d.masked,
        submittedAt: ago(9), verifiedAt: status === 'VERIFIED' ? ago(7) : null, verifiedById: status === 'VERIFIED' ? user.ananya : null,
      })),
    });
  // Diya and Mira are fully verified (their document tasks are done). Aarav has started. Kabir has submitted nothing.
  await seedDetails('diya', sampleDetails(1, 'Pune', 'Maharashtra', 'Diya Banerjee'), 'VERIFIED');
  await seedDetails('mira', sampleDetails(2, 'Kochi', 'Kerala', 'Mira Thomas'), 'VERIFIED');
  await seedDetails('aarav', sampleDetails(3, 'Bengaluru', 'Karnataka', 'Aarav Shetty').filter((d) => d.kind === 'PHONE'), 'SUBMITTED');

  // ── Recorded access (from each person's role and department) and assets ──
  const staff = await db.employee.findMany({
    where: { organizationId, status: { in: ['ACTIVE', 'ON_NOTICE'] } },
    select: { id: true, role: { select: { requirements: { where: { kind: 'ACCESS' } } } }, department: { select: { requirements: { where: { kind: 'ACCESS' } } } } },
  });
  const underReview: Record<string, string> = { [emp.dev!]: caseDev, [emp.zoya!]: caseZoya };
  await db.accessGrant.createMany({
    data: staff.flatMap((e) =>
      [...new Set([...(e.role?.requirements ?? []), ...(e.department?.requirements ?? [])].map((r) => r.name))].map((system) => ({
        organizationId, isDemo: true, employeeId: e.id, system, status: 'ACTIVE' as const, transitionCaseId: underReview[e.id] ?? null,
      })),
    ),
  });
  // Rahul's promotion needs two systems he does not have yet: proposed, awaiting Security.
  await db.accessGrant.createMany({
    data: ['AWS (production read)', 'PagerDuty'].map((system) => ({ organizationId, isDemo: true, employeeId: emp.rahul!, system, status: 'PENDING_GRANT' as const, transitionCaseId: caseRahul })),
  });

  const assetRows: [string, string, string][] = [
    ['dev', 'MacBook Pro 16"', 'Laptop'], ['dev', 'Hardware security key', 'Security device'], ['dev', 'Dell 27" display', 'Monitor'],
    ['zoya', 'MacBook Air', 'Laptop'], ['zoya', 'Jabra headset', 'Headset'],
    ['rahul', 'MacBook Pro 14"', 'Laptop'], ['sana', 'MacBook Pro 16"', 'Laptop'], ['isha', 'MacBook Pro 14"', 'Laptop'], ['tenzin', 'MacBook Pro 16"', 'Laptop'],
    ['lakshmi', 'MacBook Pro 14"', 'Laptop'], ['lakshmi', 'External display', 'Monitor'], ['neel', 'MacBook Air', 'Laptop'], ['aditi', 'MacBook Pro 14"', 'Laptop'],
    ['vikram', 'MacBook Pro 16"', 'Laptop'], ['manish', 'MacBook Air', 'Laptop'], ['gaurav', 'MacBook Air', 'Laptop'], ['nisha', 'Hardware security key', 'Security device'],
  ];
  await db.asset.createMany({
    data: assetRows.map(([key, name, category], i) => ({ organizationId, isDemo: true, employeeId: emp[key]!, name, category, assetTag: `HD-A${String(2001 + i)}` })),
  });

  // ── Knowledge items ──
  const runbook = {
    summary: 'How the payments services are released to production, including the manual approval gate.',
    purpose: 'Keeps payment releases safe and reversible.',
    scope: 'payments-api, ledger-worker and reconciliation-job.',
    dependencies: ['ArgoCD', 'GitHub release tags', 'Database migration job'],
    procedure: ['Confirm the release tag passed staging checks.', 'Run the migration job in dry-run mode and review the plan.', 'Approve the ArgoCD sync for payments-api, then ledger-worker.', 'Watch error rate and settlement lag for 15 minutes.'],
    commonIssues: ['Migration job times out on large ledger tables.', 'ledger-worker restarts if deployed before payments-api.'],
    troubleshooting: 'If settlement lag grows after release, pause ledger-worker and check the dead-letter queue.',
    recovery: 'Roll back with the previous ArgoCD revision; migrations are backward compatible for one release.',
    relatedSystems: ['ArgoCD', 'PagerDuty', 'Payments API'],
  };
  await db.knowledgeItem.createMany({
    data: [
      { organizationId, isDemo: true, title: 'Payments service deployment runbook', type: 'DEPLOYMENT_PROCEDURE', status: 'OWNER_APPROVED', ownerId: emp.dev!, successorId: emp.sana, responsibilityId: respId['Production deployment approvals'], transitionCaseId: caseDev, content: runbook, ownerApprovedAt: ago(1) },
      { organizationId, isDemo: true, title: 'Payment reconciliation incident playbook', type: 'INCIDENT_RESOLUTION', status: 'CAPTURED', ownerId: emp.dev!, responsibilityId: respId['Payments service on-call lead'], transitionCaseId: caseDev, rawAnswers: { whatItDoes: 'Steps I follow when the nightly reconciliation job reports mismatches between our ledger and the bank settlement file.', whyRequired: 'Unreconciled payments cannot be settled to merchants, so every mismatch has to be explained the same day.', systems: 'Payments API, ledger-worker, reconciliation-job', howItWorks: 'Check the reconciliation report for the failing batch id.\nRun the batch lookup query against the ledger replica.\nCompare totals with the settlement file from the bank.\nRe-run the job for that batch once the cause is fixed.', commonFailures: 'Bank file arrives late\nDuplicate webhook creates two ledger rows', howDetect: 'The nightly job posts to the payments alerts channel and pages on-call if more than five batches fail.', howRecover: 'Re-run the reconciliation job for the affected batch. If totals still differ, hold settlement for that merchant and escalate.', undocumented: 'The manual SQL I run to find the offending batch is only in my notes.' } },
      { organizationId, isDemo: true, title: 'CloudNine vendor escalation contacts', type: 'OPERATIONAL_PROCEDURE', status: 'STRUCTURED', ownerId: emp.dev!, successorId: emp.sana, responsibilityId: respId['CloudNine hosting vendor relationship'], transitionCaseId: caseDev, content: { summary: 'Who to contact at CloudNine and when to escalate.', purpose: 'Shortens vendor response time during outages.', procedure: ['Open a priority ticket in the CloudNine console.', 'If no response in 30 minutes, call the account manager.'] } },
      { organizationId, isDemo: true, title: 'Orbit Retail account history', type: 'CUSTOMER', status: 'CAPTURED', ownerId: emp.zoya!, responsibilityId: respId['Key account: Orbit Retail'], transitionCaseId: caseZoya, rawAnswers: { whatItDoes: 'Background on stakeholders, pricing history and open commitments for the Orbit Retail renewal.', whyRequired: 'The renewal is due next quarter and the relationship depends on commitments made verbally over two years.', howItWorks: 'Monthly call with their head of payments.\nQuarterly business review with finance.\nPricing changes need sign-off from our sales director.' } },
      { organizationId, isDemo: true, title: 'CI pipeline troubleshooting guide', type: 'TROUBLESHOOTING', status: 'SUCCESSOR_VALIDATED', ownerId: emp.rahul!, successorId: emp.tenzin, responsibilityId: respId['CI pipeline maintenance'], transitionCaseId: caseRahul, content: { summary: 'Common CI failures and how to fix them.', commonIssues: ['Runner disk full', 'Expired cloud credentials'], recovery: 'Recycle the runner group and re-run the failed job.' }, ownerApprovedAt: ago(4), successorValidatedAt: ago(1) },
      { organizationId, isDemo: true, title: 'On-call handbook', type: 'OPERATIONAL_PROCEDURE', status: 'VERIFIED', ownerId: emp.tenzin!, successorId: emp.sana, content: { summary: 'Expectations, escalation paths and tooling for engineers on call.', purpose: 'Gives every on-call engineer the same baseline.' }, ownerApprovedAt: ago(30), successorValidatedAt: ago(27), verifiedAt: ago(25) },
    ],
  });

  // ── Activity (audit trail) ──
  const log = (actor: string | null, action: string, summary: string, employeeKey: string, caseId: string | null, at: Date) => ({
    organizationId, actorId: actor ? user[actor] : null, action, entityType: 'TransitionCase', entityId: caseId ?? emp[employeeKey]!, summary,
    employeeId: emp[employeeKey], transitionCaseId: caseId, createdAt: at,
  });
  await db.activityLog.createMany({
    data: [
      log('ananya', 'transition.created', `Ananya Krishnan started onboarding for ${nameOf.diya}`, 'diya', caseDiya, ago(18)),
      log('ananya', 'transition.created', `Ananya Krishnan started onboarding for ${nameOf.mira}`, 'mira', caseMira, ago(15)),
      log('ananya', 'transition.created', `Ananya Krishnan started onboarding for ${nameOf.kabir}`, 'kabir', caseKabir, ago(11)),
      log('ananya', 'transition.created', `Ananya Krishnan initiated offboarding for ${nameOf.dev}`, 'dev', caseDev, ago(8)),
      log('meera', 'transition.approved', `Meera Nair approved the promotion for ${nameOf.rahul}`, 'rahul', caseRahul, ago(6)),
      log('ananya', 'transition.created', `Ananya Krishnan started onboarding for ${nameOf.aarav}`, 'aarav', caseAarav, ago(6)),
      log('ananya', 'transition.created', `Ananya Krishnan initiated offboarding for ${nameOf.zoya}`, 'zoya', caseZoya, ago(4)),
      log('karthik', 'task.blocked', `Karthik Iyer marked “Prepare and ship laptop” as blocked for ${nameOf.mira}`, 'mira', caseMira, ago(2, 3)),
      log('farah', 'transition.submitted', `Farah Sheikh requested a department change for ${nameOf.lakshmi}`, 'lakshmi', caseLakshmi, ago(2)),
      log('dev', 'knowledge.approved', `Dev Malhotra approved “Payments service deployment runbook”`, 'dev', caseDev, ago(1, 2)),
      log('ananya', 'transition.submitted', `Ananya Krishnan submitted onboarding for ${nameOf.yash} for approval`, 'yash', caseYash, ago(1)),
      log('karthik', 'task.completed', `Karthik Iyer completed “Provision required systems” for ${nameOf.diya}`, 'diya', caseDiya, ago(0, 5)),
      log(null, 'readiness.changed', `${nameOf.diya} is ready to join`, 'diya', caseDiya, ago(0, 4)),
    ],
  });

  // ── Notifications ──
  const caseOf: Record<string, string> = { mira: `/onboarding/${caseMira}`, kabir: `/onboarding/${caseKabir}`, diya: `/onboarding/${caseDiya}`, aarav: `/onboarding/${caseAarav}`, yash: `/onboarding/${caseYash}`, dev: `/transitions/${caseDev}`, rahul: `/transitions/${caseRahul}`, lakshmi: `/transitions/${caseLakshmi}` };
  const n = (to: string, type: Prisma.NotificationCreateManyInput['type'], title: string, body: string, employeeKey: string, at: Date, read = false) => ({
    organizationId, userId: user[to]!, type, title, body, link: caseOf[employeeKey] ?? `/employees/${emp[employeeKey]}`, createdAt: at, readAt: read ? at : null,
  });
  await db.notification.createMany({
    data: [
      n('ananya', 'TRANSITION_BLOCKED', `${nameOf.mira}'s onboarding is blocked`, 'Laptop shipment is held at customs. Joining in 3 days.', 'mira', ago(2, 3)),
      n('ananya', 'TASK_OVERDUE', 'Critical task overdue', `${nameOf.kabir} has not submitted identity and employment documents.`, 'kabir', ago(1)),
      n('ananya', 'EMPLOYEE_JOINING_SOON', `${nameOf.diya} joins in 2 days`, 'All critical requirements are complete.', 'diya', ago(0, 4)),
      n('ananya', 'DEPARTURE_APPROACHING', `${nameOf.dev} leaves in 9 days`, 'Two high-priority responsibilities have no successor.', 'dev', ago(0, 6)),
      n('ananya', 'TASK_ASSIGNED', `New tasks: onboarding for ${nameOf.aarav}`, 'You own 3 tasks in this workflow.', 'aarav', ago(6), true),
      n('meera', 'APPROVAL_REQUIRED', `Approval needed: onboarding for ${nameOf.yash}`, 'Submitted by Ananya Krishnan.', 'yash', ago(1)),
      n('meera', 'APPROVAL_REQUIRED', `Approval needed: department change for ${nameOf.lakshmi}`, 'Product → Engineering, effective in 18 days.', 'lakshmi', ago(2)),
      n('meera', 'TRANSITION_BLOCKED', `${nameOf.mira}'s onboarding is blocked`, 'Laptop shipment is held at customs.', 'mira', ago(2, 3)),
      n('vikram', 'DEPARTURE_APPROACHING', `${nameOf.dev} leaves in 9 days`, 'Identify successors for the responsibilities without one.', 'dev', ago(0, 6)),
      n('vikram', 'TASK_OVERDUE', 'Critical task overdue', `“Identify responsibilities and successors” for ${nameOf.dev} was due 3 days ago.`, 'dev', ago(1)),
      n('karthik', 'TASK_ASSIGNED', `New tasks: onboarding for ${nameOf.aarav}`, 'You own 5 tasks in this workflow.', 'aarav', ago(6)),
      n('karthik', 'TASK_DUE_SOON', 'Task due soon', `“Create directory account” for ${nameOf.aarav} is due in a week.`, 'aarav', ago(0, 8)),
      n('nisha', 'APPROVAL_REQUIRED', 'Access review awaiting you', `Review access changes for ${nameOf.rahul}'s promotion.`, 'rahul', ago(3)),
      n('aditi', 'EMPLOYEE_JOINING_SOON', `${nameOf.diya} joins your team in 2 days`, 'Schedule the team introduction.', 'diya', ago(0, 4)),
      { ...n('diya', 'TASK_ASSIGNED', 'Welcome to Halcyon Dynamics', 'Read the welcome guide before your first day.', 'diya', ago(1)), link: '/portal' },
      n('dev', 'KNOWLEDGE_VALIDATION_REQUIRED', 'Knowledge capture pending', 'Two knowledge items still need your input before your last day.', 'dev', ago(1)),
    ],
  });

  await db.organizationSetting.createMany({
    data: [
      { organizationId, key: 'notifications.email', value: { enabled: false } },
      {
        organizationId, key: 'portal.content',
        value: {
          intro: 'Halcyon Dynamics builds payment infrastructure for retailers across Asia-Pacific. We are about 300 people across Bengaluru, Pune and Singapore, and most teams work hybrid.',
          welcomeGuide: ['Your first week is for meeting people and getting set up — nobody expects shipped work.', 'Your laptop arrives before day one. Sign in with the account details IT sends to your personal email.', 'Your mentor is your first stop for any question, however small.'],
          policies: [
            { title: 'Code of conduct', summary: 'How we treat each other, customers and partners.' },
            { title: 'Information security', summary: 'Device, password and data-handling rules. MFA is mandatory on every system.' },
            { title: 'Hybrid working', summary: 'Teams agree two anchor days a week; the rest is your choice.' },
            { title: 'Leave and holidays', summary: '24 days of annual leave plus public holidays for your location.' },
          ],
          faqs: [
            { question: 'What time should I arrive on day one?', answer: 'Your first-day schedule is shown above. If it is empty, your manager will confirm the start time.' },
            { question: 'What should I bring?', answer: 'A government photo ID. Everything else is provided.' },
            { question: 'Who do I contact if my laptop has not arrived?', answer: 'Reply to the IT welcome email or message your manager.' },
            { question: 'When do I get paid?', answer: 'Salaries are paid on the last working day of each month.' },
          ],
        },
      },
    ],
  });

  // ── Leave and attendance ──
  const policy = DEFAULT_POLICY;
  await db.organizationSetting.create({ data: { organizationId, key: 'work.policy', value: { ...policy } } });
  const localToday = localDate(policy.timezone);
  const lday = (n: number) => addDays(localToday, n);

  const leaveTypeDefs = [
    { code: 'EL', name: 'Earned leave', annualDays: 18, accrual: 'MONTHLY' as const, carryForwardMax: 30, encashable: true },
    { code: 'CL', name: 'Casual leave', annualDays: 8, accrual: 'UPFRONT' as const, carryForwardMax: 0 },
    { code: 'SL', name: 'Sick leave', annualDays: 10, accrual: 'UPFRONT' as const, carryForwardMax: 0 },
    { code: 'LWP', name: 'Leave without pay', annualDays: 0, accrual: 'UPFRONT' as const, carryForwardMax: 0, isPaid: false, tracksBalance: false },
  ];
  const leaveType: Record<string, string> = {};
  for (const [i, t] of leaveTypeDefs.entries()) leaveType[t.code] = (await db.leaveType.create({ data: { organizationId, sortOrder: i, ...t } })).id;

  // Fixed-date holidays for this year and next. Some apply to one location only.
  const fixedHolidays: [number, number, string, string?][] = [
    [1, 1, "New Year's Day"], [1, 26, 'Republic Day'], [5, 1, 'Maharashtra Day', 'Pune'], [8, 9, 'National Day', 'Singapore'], [8, 15, 'Independence Day'],
    [10, 2, 'Gandhi Jayanti'], [11, 1, 'Karnataka Rajyotsava', 'Bengaluru'], [12, 25, 'Christmas Day'],
  ];
  const holidayRows = [localToday.getUTCFullYear(), localToday.getUTCFullYear() + 1].flatMap((y) => fixedHolidays.map(([m, d, name, location]) => ({ organizationId, date: new Date(Date.UTC(y, m - 1, d)), name, location: location ?? '' })));
  await db.holiday.createMany({ data: holidayRows });
  const holidaysFor = (location: string) => new Set(holidayRows.filter((h) => h.location === '' || h.location === location).map((h) => isoDate(h.date)));
  const person = (key: string) => people.find((p) => p.key === key)!;
  /** The nth working day from today for this person (negative = in the past). */
  const workday = (key: string, n: number) => {
    const hol = holidaysFor(person(key).location);
    let d = localToday;
    for (let left = Math.abs(n); left > 0; ) {
      d = addDays(d, n < 0 ? -1 : 1);
      if (isWorkingDay(d, policy, hol)) left--;
    }
    return d;
  };

  type LeaveSeed = { who: string; type: string; from: number; length: number; status: 'PENDING' | 'APPROVED' | 'REJECTED'; reason?: string; by?: string; note?: string; half?: boolean };
  const leaveSeeds: LeaveSeed[] = [
    { who: 'rahul', type: 'EL', from: -9, length: 2, status: 'APPROVED', reason: 'Family function in Kolkata.', by: 'aditi' },
    { who: 'sana', type: 'CL', from: 4, length: 3, status: 'APPROVED', reason: 'Travelling home.', by: 'vikram' },
    { who: 'lakshmi', type: 'SL', from: -3, length: 1, status: 'APPROVED', reason: 'Fever.', by: 'priya' },
    { who: 'gaurav', type: 'CL', from: 0, length: 1, status: 'APPROVED', reason: 'Personal errand.', by: 'meera' },
    { who: 'isha', type: 'EL', from: 6, length: 2, status: 'PENDING', reason: 'Sister\u2019s wedding.' },
    { who: 'neel', type: 'SL', from: -1, length: 1, status: 'PENDING', reason: 'Was unwell yesterday.', half: true },
    { who: 'dev', type: 'EL', from: 3, length: 2, status: 'PENDING', reason: 'Moving house before my last day.' },
    { who: 'ananya', type: 'CL', from: 8, length: 1, status: 'PENDING', reason: 'School event.' },
    { who: 'manish', type: 'EL', from: 2, length: 4, status: 'REJECTED', reason: 'Short trip.', by: 'arjun', note: 'Quarter-end close that week. Please pick dates after the 5th.' },
  ];
  for (const l of leaveSeeds) {
    const startDate = workday(l.who, l.from);
    if (!isWorkingDay(startDate, policy, holidaysFor(person(l.who).location))) continue; // "today" fell on a day off
    let endDate = startDate;
    while (countLeaveDays({ startDate, endDate, startHalf: false, endHalf: false }, policy, holidaysFor(person(l.who).location)) < l.length) endDate = addDays(endDate, 1);
    const days = countLeaveDays({ startDate, endDate, startHalf: !!l.half, endHalf: false }, policy, holidaysFor(person(l.who).location));
    if (startDate.getUTCFullYear() !== endDate.getUTCFullYear() || days === 0) continue; // never seed a request the app itself would refuse
    const request = await db.leaveRequest.create({
      data: {
        organizationId, isDemo: true, employeeId: emp[l.who]!, leaveTypeId: leaveType[l.type]!, startDate, endDate, startHalf: !!l.half, days, reason: l.reason ?? null, status: l.status,
        decidedById: l.by ? user[l.by] : null, decidedAt: l.by ? ago(Math.max(1, -l.from + 2)) : null, decisionNote: l.note ?? null, createdAt: ago(Math.max(1, -l.from + 3)),
      },
    });
    if (l.status === 'APPROVED') await db.leaveLedgerEntry.create({ data: { organizationId, employeeId: emp[l.who]!, leaveTypeId: leaveType[l.type]!, year: startDate.getUTCFullYear(), kind: 'TAKEN', days: -days, leaveRequestId: request.id, actorId: l.by ? user[l.by] : null } });
  }
  const approvedLeave = await db.leaveRequest.findMany({ where: { organizationId, status: 'APPROVED' }, select: { employeeId: true, startDate: true, endDate: true } });
  const onLeave = (employeeId: string, d: Date) => approvedLeave.some((l) => l.employeeId === employeeId && l.startDate <= d && l.endDate >= d);

  // Attendance for the last six weeks. Deterministic, so the demo looks the same after every seed.
  const chance = (text: string) => {
    let h = 2166136261;
    for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return ((h >>> 0) % 10_000) / 10_000;
  };
  const clocksInToday = new Set(['vikram', 'aditi', 'sana', 'rahul', 'isha', 'tenzin', 'priya', 'lakshmi', 'arjun', 'zoya', 'karthik', 'nisha', 'farah']);
  const attendance: Prisma.AttendanceDayCreateManyInput[] = [];
  const nowMs = Date.now();
  for (const p of people) {
    if (p.status === 'PRE_JOINING') continue;
    const hol = holidaysFor(p.location);
    for (let back = 42; back >= 0; back--) {
      const date = lday(-back);
      if (date < p.joined || !isWorkingDay(date, policy, hol) || onLeave(emp[p.key]!, date)) continue;
      const r = chance(`${p.key}:${isoDate(date)}`);
      const inAt = zonedTime(policy.timezone, date, '09:00').getTime() + Math.round(chance(`in:${p.key}:${isoDate(date)}`) * 60) * 60_000;
      if (back === 0) {
        // Today: some people are in, the demo logins that clock in by hand are not.
        if (clocksInToday.has(p.key) && inAt < nowMs) attendance.push({ organizationId, isDemo: true, employeeId: emp[p.key]!, date, firstIn: new Date(inAt), openSince: new Date(inAt) });
        continue;
      }
      if (p.key === 'harsh' && date.getTime() === workday('harsh', -2).getTime()) { // forgot to clock out
        attendance.push({ organizationId, isDemo: true, employeeId: emp[p.key]!, date, firstIn: new Date(inAt), openSince: new Date(inAt) });
        continue;
      }
      if ((p.key === 'rahul' && date.getTime() === workday('rahul', -1).getTime()) || r < 0.03) continue; // an absence
      const minutes = r < 0.07 ? 250 + Math.round(r * 1000) : 500 + Math.round(chance(`len:${p.key}:${isoDate(date)}`) * 70);
      attendance.push({ organizationId, isDemo: true, employeeId: emp[p.key]!, date, firstIn: new Date(inAt), lastOut: new Date(inAt + minutes * 60_000), workedMinutes: minutes });
    }
  }
  await db.attendanceDay.createMany({ data: attendance, skipDuplicates: true });
  const correction = (key: string, back: number, from: string, to: string, reason: string) => {
    const date = workday(key, -back);
    return { organizationId, isDemo: true, employeeId: emp[key]!, date, clockIn: zonedTime(policy.timezone, date, from), clockOut: zonedTime(policy.timezone, date, to), reason, createdAt: ago(0, 2 + back) };
  };
  await db.attendanceRegularisation.createMany({
    data: [
      correction('harsh', 2, '09:40', '18:35', 'Forgot to clock out after the office network outage.'),
      correction('rahul', 1, '09:15', '18:10', 'Worked from the data centre; could not reach the app.'),
    ],
  });

  // ── Projects, allocations and timesheets ──
  const projectDefs = [
    { code: 'LUM', name: 'Lumen Retail integration', client: 'Lumen Retail', billable: true, manager: 'vikram', start: -120, description: 'Card and UPI acceptance for 240 Lumen stores.' },
    { code: 'ORB', name: 'Orbit Mart rollout', client: 'Orbit Mart', billable: true, manager: 'priya', start: -60, description: 'Checkout rollout across Orbit Mart outlets in Singapore.' },
    { code: 'PLAT', name: 'Platform reliability', client: null, billable: false, manager: 'aditi', start: -300, description: 'On-call, incident follow-ups and resilience work.' },
    { code: 'KYC', name: 'Kestrel KYC pilot', client: 'Kestrel Bank', billable: true, manager: 'vikram', start: -30, status: 'ON_HOLD' as const, description: 'Paused until the client signs the data-sharing agreement.' },
    { code: 'INT', name: 'Internal and training', client: null, billable: false, manager: null, start: -400, openToAll: true, description: 'Company meetings, training and hiring. Anyone can log time here.' },
  ];
  const project: Record<string, string> = {};
  for (const p of projectDefs) {
    project[p.code] = (await db.project.create({ data: { organizationId, isDemo: true, code: p.code, name: p.name, client: p.client, description: p.description, billable: p.billable, openToAll: p.openToAll ?? false, status: p.status ?? 'ACTIVE', startDate: day(p.start), managerId: p.manager ? emp[p.manager]! : null } })).id;
  }
  // Dev is planned at 110% and leaves in nine days: both show up as planning warnings.
  const allocationDefs: [string, string, number, string][] = [
    ['LUM', 'dev', 60, 'Tech lead'], ['LUM', 'sana', 80, 'Backend'], ['LUM', 'isha', 50, 'Frontend'], ['LUM', 'lakshmi', 40, 'Design'], ['LUM', 'neel', 50, 'Product'],
    ['ORB', 'rahul', 50, 'Platform'], ['ORB', 'neel', 50, 'Product'], ['ORB', 'lakshmi', 40, 'Design'], ['ORB', 'tenzin', 30, 'Reliability'],
    ['PLAT', 'dev', 50, 'On-call lead'], ['PLAT', 'rahul', 50, 'CI/CD'], ['PLAT', 'tenzin', 70, 'SRE'], ['PLAT', 'aditi', 30, 'Owner'], ['PLAT', 'isha', 30, 'Tooling'],
  ];
  const startOf = (code: string, key: string) => {
    const projectStart = day(projectDefs.find((p) => p.code === code)!.start);
    return person(key).joined > projectStart ? person(key).joined : projectStart;
  };
  await db.projectAllocation.createMany({ data: allocationDefs.map(([code, key, percent, role]) => ({ projectId: project[code]!, employeeId: emp[key]!, percent, role, startDate: startOf(code, key) })) });

  // Timesheets built from the attendance above, so logged hours and clocked hours tell the same story.
  const thisWeek = weekStartOf(localToday);
  const approverOf: Record<string, string> = { dev: 'vikram', sana: 'vikram', aditi: 'vikram', isha: 'aditi', rahul: 'aditi', tenzin: 'aditi', neel: 'priya', lakshmi: 'priya' };
  // Last week: a mix of waiting, approved, sent back and never submitted.
  const lastWeek: Record<string, 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'DRAFT'> = { dev: 'SUBMITTED', isha: 'SUBMITTED', rahul: 'SUBMITTED', neel: 'SUBMITTED', sana: 'APPROVED', tenzin: 'APPROVED', aditi: 'REJECTED', lakshmi: 'DRAFT' };
  const quarter = (minutes: number) => Math.round(minutes / 15) * 15;
  for (const key of Object.keys(approverOf)) {
    const mine = allocationDefs.filter(([, k]) => k === key);
    const share = mine.reduce((n, [, , pct]) => n + pct, 0);
    for (let back = 4; back >= 1; back--) {
      const weekStart = addDays(thisWeek, -7 * back);
      const status = back === 1 ? lastWeek[key]! : 'APPROVED';
      const entries: { projectId: string; date: Date; minutes: number; billable: boolean }[] = [];
      for (const a of attendance.filter((x) => x.employeeId === emp[key] && x.lastOut && x.date >= weekStart && x.date <= addDays(weekStart, 6))) {
        const date = a.date as Date;
        let left = Math.min(quarter(a.workedMinutes ?? 0), 540);
        // A short slot of internal time on some days, then the rest by planned share.
        const internal = chance(`int:${key}:${isoDate(date)}`) < 0.4 ? 45 : 0;
        if (internal) { entries.push({ projectId: project.INT!, date, minutes: internal, billable: false }); left -= internal; }
        const total = left;
        mine.forEach(([code, , pct], i) => {
          if (date < startOf(code, key)) return;
          const minutes = i === mine.length - 1 ? left : Math.min(left, quarter((total * pct) / share));
          if (minutes >= 15) entries.push({ projectId: project[code]!, date, minutes, billable: projectDefs.find((p) => p.code === code)!.billable });
          left -= minutes;
        });
      }
      if (!entries.length) continue;
      const decided = status === 'APPROVED' || status === 'REJECTED';
      await db.timesheet.create({
        data: {
          organizationId, isDemo: true, employeeId: emp[key]!, weekStart, status,
          totalMinutes: entries.reduce((n, e) => n + e.minutes, 0), billableMinutes: entries.filter((e) => e.billable).reduce((n, e) => n + e.minutes, 0),
          submittedAt: status === 'DRAFT' ? null : addDays(weekStart, 5),
          decidedById: decided ? user[approverOf[key]!] : null, decidedAt: decided ? addDays(weekStart, 7) : null,
          decisionNote: status === 'REJECTED' ? 'Thursday shows 9 hours on Platform reliability but you were at the Lumen workshop. Please split it.' : null,
          entries: { create: entries },
        },
      });
    }
  }

  // ── Payroll ──
  // Where people work decides which state's professional tax and welfare fund rules apply.
  await db.workLocation.createMany({
    data: [['Bengaluru', 'KA'], ['Pune', 'MH'], ['Chennai', 'TN'], ['Singapore', null], ['Remote', null]].map(([name, state]) => ({ organizationId, isDemo: true, name: name!, state })),
  });
  // Illustrative figures, entered from memory and deliberately left unconfirmed: a run says so until someone vouches for them.
  const noOverride = { monthAmounts: [] };
  const demoRules: Record<string, object> = {
    KA: { pt: { enabled: true, frequency: 'MONTHLY', deductIn: [], slabs: [{ upTo: 24_999, amount: 0, ...noOverride }, { upTo: null, amount: 200, monthAmounts: [{ month: 2, amount: 300 }] }] }, lwf: { enabled: true, employee: 20, employer: 40, months: [12] } },
    MH: { pt: { enabled: true, frequency: 'MONTHLY', deductIn: [], slabs: [{ upTo: 7_500, amount: 0, ...noOverride }, { upTo: 10_000, amount: 175, ...noOverride }, { upTo: null, amount: 200, monthAmounts: [{ month: 2, amount: 300 }] }] }, lwf: { enabled: true, employee: 12, employer: 36, months: [6, 12] } },
    TN: { pt: { enabled: true, frequency: 'HALF_YEARLY', deductIn: [9, 3], slabs: [{ upTo: 21_000, amount: 0, ...noOverride }, { upTo: 30_000, amount: 135, ...noOverride }, { upTo: 45_000, amount: 315, ...noOverride }, { upTo: 60_000, amount: 690, ...noOverride }, { upTo: 75_000, amount: 1_025, ...noOverride }, { upTo: null, amount: 1_250, ...noOverride }] }, lwf: { enabled: true, employee: 20, employer: 40, months: [12] } },
  };
  await db.statutoryRule.createMany({
    data: Object.entries(demoRules).map(([state, data]) => ({
      organizationId, isDemo: true, state, effectiveFrom: '2020-04', data, status: 'APPROVED' as const,
      source: 'Demo figures entered from memory. Not checked against the current state notification.',
      proposedById: user.gaurav, decidedById: user.meera, decidedAt: ago(400),
    })),
  });
  await db.organizationSetting.create({ data: { organizationId, key: 'payroll.settings', value: { ...DEFAULT_SETTINGS, lopFromAbsence: true } } });
  const monthlyGross: Record<string, number> = {
    meera: 450_000, ananya: 180_000, farah: 110_000, vikram: 380_000, aditi: 260_000, dev: 300_000, sana: 210_000, rahul: 140_000, isha: 95_000, tenzin: 190_000,
    priya: 320_000, neel: 170_000, lakshmi: 130_000, arjun: 350_000, zoya: 200_000, manish: 60_000, gaurav: 240_000, karthik: 200_000, harsh: 20_000, nisha: 230_000,
    aarav: 120_000, mira: 110_000, kabir: 150_000, diya: 100_000, yash: 90_000,
  };
  await db.salaryStructure.createMany({
    data: people.map((p) => {
      // Indian statutory deductions do not apply to people employed in Singapore.
      const local = p.location !== 'Singapore';
      return {
        organizationId, isDemo: true, employeeId: emp[p.key]!, effectiveFrom: p.joined, reason: 'Offer letter',
        // People working remotely have no office, so the state is named on their salary record. Mira's has not been decided yet.
        dataEncrypted: encryptJson({ monthlyGross: monthlyGross[p.key]!, basicPercent: null, pf: local, esi: local, pt: local, tds: local, annualCtc: null, state: ({ sana: 'KA', tenzin: 'TN', nisha: 'MH' } as Record<string, string>)[p.key] ?? null }),
        // Nobody sets their own salary: the controller's was set by the COO.
        createdById: p.key === 'gaurav' ? user.meera! : user.gaurav!,
      };
    }),
  });
  // Verified bank details for established staff, except two who still need to submit them.
  await db.employeeDetail.createMany({
    data: people.filter((p) => p.status !== 'PRE_JOINING' && p.key !== 'harsh' && p.key !== 'tenzin').map((p, i) => ({
      organizationId, isDemo: true, employeeId: emp[p.key]!, kind: 'BANK_ACCOUNT' as const, status: 'VERIFIED' as const,
      dataEncrypted: encryptJson({ holderName: p.name, accountNumber: `50100${300500 + i}`, ifsc: 'HDFC0001234', bankName: 'HDFC Bank' }),
      masked: { holderName: p.name, accountNumber: `•••• ${String(300500 + i).slice(-4)}`, ifsc: 'HDFC0001234', bankName: 'HDFC Bank' },
      submittedAt: ago(200), verifiedAt: ago(198), verifiedById: user.ananya,
    })),
  });
  // Verified PANs for the same people, except two whose PAN is still unverified: the tax file names them rather than guessing.
  await db.employeeDetail.createMany({
    data: people.filter((p) => p.status !== 'PRE_JOINING' && !['harsh', 'tenzin', 'farah', 'neel'].includes(p.key)).map((p, i) => ({
      organizationId, isDemo: true, employeeId: emp[p.key]!, kind: 'PAN' as const, status: 'VERIFIED' as const,
      dataEncrypted: encryptJson({ number: `ABCPH${3100 + i}K` }), masked: { number: `AB••••••${String(3100 + i).slice(-1)}K` },
      submittedAt: ago(200), verifiedAt: ago(198), verifiedById: user.ananya,
    })),
  });
  // What the monthly returns need: the organisation's registrations (made-up demo numbers), and each person's UAN.
  // Manish has no UAN recorded yet, so the provident fund return leaves him out and says so.
  await db.organizationSetting.create({
    data: { organizationId, key: 'payroll.employer', value: { legalName: 'Halcyon Dynamics Private Limited', address: '4th Floor, Indiranagar 100 Feet Road, Bengaluru 560038', pan: 'AAACH1234K', tan: 'BLRH01234A', pfCode: 'KABLR0012345000', esiCode: '53000123450001001', signatoryName: 'Gaurav Sinha', signatoryTitle: 'Financial Controller', eps: { rate: 8.33, wageCeiling: 15_000 } } },
  });
  await db.statutoryId.createMany({
    data: people.filter((p) => p.status !== 'PRE_JOINING' && p.location !== 'Singapore' && p.key !== 'manish').map((p, i) => ({
      organizationId, isDemo: true, employeeId: emp[p.key]!, updatedById: user.gaurav,
      dataEncrypted: encryptJson({ uan: `1009${String(10_000_000 + i * 7919).padStart(8, '0')}`, esiNumber: p.key === 'harsh' ? '5300123456' : '' }),
    })),
  });
  const monthOf = (d: Date) => isoDate(d).slice(0, 7);
  const thisMonth = monthOf(localToday);
  const lastMonth = monthOf(new Date(Date.UTC(localToday.getUTCFullYear(), localToday.getUTCMonth() - 1, 1)));
  await db.loan.create({ data: { organizationId, isDemo: true, employeeId: emp.rahul!, label: 'Relocation advance', startMonth: lastMonth, createdById: user.gaurav, dataEncrypted: encryptJson({ principal: 60_000, emi: 10_000, outstanding: 60_000, repayments: [], note: 'Move from Kolkata to Pune.' }) } });
  await db.payAdjustment.createMany({
    data: [
      { organizationId, isDemo: true, employeeId: emp.isha!, month: thisMonth, isEarning: true, label: 'Referral bonus', dataEncrypted: encryptJson({ amount: 15_000, note: 'Referred Tenzin Dorji.' }), createdById: user.gaurav },
      { organizationId, isDemo: true, employeeId: emp.harsh!, month: thisMonth, isEarning: false, label: 'Headset replacement', dataEncrypted: encryptJson({ amount: 1_500 }), createdById: user.gaurav },
    ],
  });
  // Income-tax declarations for this financial year. Dev is on the old regime: one investment is verified,
  // the rent proof is waiting for payroll, and the insurance has no proof yet. Isha joined mid-year from another employer.
  const fyStartYear = localToday.getUTCMonth() >= 3 ? localToday.getUTCFullYear() : localToday.getUTCFullYear() - 1;
  const financialYear = `${fyStartYear}-${String((fyStartYear + 1) % 100).padStart(2, '0')}`;
  const proofPdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 160]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
  const proof = async (name: string) => { const key = newStorageKey(organizationId); await storage.put(key, proofPdf); return { proofKey: key, proofName: name, proofMime: 'application/pdf' }; };
  const noProof = { proofKey: null, proofName: null, proofMime: null };
  const undecided = { approved: null, note: null, decidedById: null, decidedAt: null };
  await db.taxDeclaration.createMany({
    data: [
      {
        organizationId, isDemo: true, employeeId: emp.dev!, financialYear, regime: 'OLD' as const, regimeChosenAt: ago(200),
        dataEncrypted: encryptJson({
          metro: false, previous: null,
          items: [
            { id: 'demo-elss', section: 'C80', label: 'ELSS mutual fund', declared: 100_000, status: 'VERIFIED', approved: 100_000, note: null, decidedById: user.gaurav, decidedAt: ago(20).toISOString(), ...(await proof('elss-statement.pdf')) },
            { id: 'demo-rent', section: 'RENT', label: 'Flat in Indiranagar, 12 months', declared: 360_000, status: 'PROOF_SUBMITTED', ...undecided, ...(await proof('rent-receipts.pdf')) },
            { id: 'demo-health', section: 'D80', label: 'Family health insurance', declared: 20_000, status: 'DECLARED', ...undecided, ...noProof },
          ],
        }),
      },
      { organizationId, isDemo: true, employeeId: emp.aditi!, financialYear, regime: 'NEW' as const, regimeChosenAt: ago(200), dataEncrypted: encryptJson({ metro: false, previous: null, items: [] }) },
      {
        organizationId, isDemo: true, employeeId: emp.isha!, financialYear, regime: 'NEW' as const, regimeChosenAt: ago(60),
        dataEncrypted: encryptJson({ metro: false, items: [], previous: { employer: 'Northwind Labs', income: 380_000, tds: 9_000, verified: false } }),
      },
    ],
  });

  // Last month's payroll goes through the real flow: prepared by payroll, approved by an administrator, then recorded as paid.
  const actor = (key: string, systemRole: 'PAYROLL' | 'ADMIN') => ({ id: user[key]!, organizationId, email: emailOf(nameOf[key]!), name: nameOf[key]!, systemRole, employeeId: emp[key]! });
  const paidRun = await createRun(actor('gaurav', 'PAYROLL'), lastMonth);
  await submitRun(actor('gaurav', 'PAYROLL'), paidRun.id);
  await decideRun(actor('meera', 'ADMIN'), paidRun.id, { decision: 'APPROVE' });
  await markPaid(actor('gaurav', 'PAYROLL'), paidRun.id, 'HDFC-BULK-DEMO-0001');
  await db.payrollRun.update({ where: { id: paidRun.id }, data: { isDemo: true } });
  // Zoya leaves in three weeks: payroll has started her settlement and noted two days of notice not served.
  const zoyaSettlement = await startSettlement(actor('gaurav', 'PAYROLL'), emp.zoya!);
  await recalculateSettlement(actor('gaurav', 'PAYROLL'), zoyaSettlement.id, { noticeShortfallDays: 2, otherEarnings: [], otherDeductions: [], note: 'Notice waived to 28 days by her manager.' });
  await db.finalSettlement.update({ where: { id: zoyaSettlement.id }, data: { isDemo: true } });

  // Seeding is not news: do not leave everyone with an unread "payslip ready" notice.
  await db.notification.deleteMany({ where: { organizationId, type: { in: ['PAYSLIP_AVAILABLE', 'PAYROLL_APPROVAL'] } } });

  // ── Expenses ──
  // A one-page PDF stands in for a receipt.
  const receiptPdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 160]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 58>>stream\nBT /F1 14 Tf 24 90 Td (Demo receipt - Halcyon Dynamics) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
  const receipt = async () => { const key = newStorageKey(organizationId); await storage.put(key, receiptPdf); return { receiptKey: key, receiptName: 'receipt.pdf', receiptMime: 'application/pdf' }; };
  const claim = { organizationId, isDemo: true };
  await db.expenseClaim.create({ data: { ...claim, employeeId: emp.isha!, title: 'Cab to the Lumen workshop', category: 'Travel', expenseDate: lday(-3), amount: 480, status: 'SUBMITTED', submittedAt: ago(2) } });
  await db.expenseClaim.create({ data: { ...claim, employeeId: emp.rahul!, title: 'Flight to Singapore for the Orbit rollout', category: 'Travel', expenseDate: lday(-6), amount: 31_500, projectId: project.ORB!, justification: 'Booked four days out when the rollout date moved; cheaper fares were gone.', flags: ['OVER_LIMIT'], status: 'SUBMITTED', submittedAt: ago(4), ...(await receipt()) } });
  const sanaAdjustment = await db.payAdjustment.create({ data: { organizationId, isDemo: true, employeeId: emp.sana!, month: thisMonth, isEarning: true, label: 'Expense: AWS certification exam', dataEncrypted: encryptJson({ amount: 12_000, note: 'Approved expense claim (training)' }), createdById: user.vikram } });
  await db.expenseClaim.create({ data: { ...claim, employeeId: emp.sana!, title: 'AWS certification exam', category: 'Training', expenseDate: lday(-12), amount: 12_000, status: 'APPROVED', submittedAt: ago(10), decidedById: user.vikram, decidedAt: ago(8), payAdjustmentId: sanaAdjustment.id, payMonth: thisMonth, ...(await receipt()) } });
  await db.expenseClaim.create({ data: { ...claim, employeeId: emp.dev!, title: 'Team lunch after the release', category: 'Meals', expenseDate: lday(-9), amount: 2_800, status: 'REJECTED', submittedAt: ago(8), decidedById: user.vikram, decidedAt: ago(7), decisionNote: 'Please attach the itemised bill, not the card slip.', ...(await receipt()) } });
  await db.expenseClaim.create({ data: { ...claim, employeeId: emp.dev!, title: 'Keyboard replacement', category: 'Equipment', expenseDate: lday(-2), amount: 3_400 } });

  // ── Helpdesk ──
  const ticket = async (n: number, by: string, category: string, subject: string, status: 'OPEN' | 'IN_PROGRESS' | 'WAITING' | 'RESOLVED', messages: [string, string, boolean?][], assignee?: string, daysAgo = 2) =>
    db.ticket.create({
      data: {
        organizationId, isDemo: true, number: 1000 + n, requesterId: user[by]!, category, subject, status, assigneeId: assignee ? user[assignee] : null,
        firstResponseAt: messages.some(([who, , internal]) => who !== by && !internal) ? ago(daysAgo - 1, 4) : null, resolvedAt: status === 'RESOLVED' ? ago(0, 6) : null, createdAt: ago(daysAgo), updatedAt: ago(0, 5),
        messages: { create: messages.map(([who, body, internal], i) => ({ authorId: user[who]!, body, internal: !!internal, createdAt: ago(daysAgo, -i * 3) })) },
      },
    });
  await ticket(1, 'dev', 'PAYROLL', 'Form 16 for the last financial year', 'OPEN', [['dev', 'I need my Form 16 for the home-loan application before I leave. Can it be issued early?']], undefined, 1);
  await ticket(2, 'vikram', 'IT', 'VPN drops every hour on the Bengaluru office network', 'IN_PROGRESS', [['vikram', 'Since Monday the VPN disconnects roughly every hour. Three people on my team see the same.'], ['karthik', 'Thanks. We are checking the gateway logs. Does it also happen on mobile tethering?'], ['karthik', 'Gateway firmware was updated on Sunday: likely cause. Rollback planned tonight.', true]], 'karthik', 3);
  await ticket(3, 'aditi', 'LEAVE', 'How much earned leave carries into next year?', 'RESOLVED', [['aditi', 'I have about 12 days of earned leave left. How much carries forward?'], ['ananya', 'Up to 30 days of earned leave carry forward. Casual and sick leave lapse on 31 December.']], 'ananya', 4);
  await ticket(4, 'diya', 'DOCUMENTS', 'Which ID proof is accepted for joining?', 'WAITING', [['diya', 'My passport is being renewed. Is a driving licence acceptable for the joining formalities?'], ['farah', 'Yes, a driving licence works. Could you confirm it shows your current address?']], 'farah', 2);

  // ── Performance ──
  const goal = async (key: string, title: string, progress: number, due: number, updates: [number, string][] = [], status: 'ACTIVE' | 'DONE' = progress === 100 ? 'DONE' : 'ACTIVE') =>
    db.goal.create({ data: { organizationId, isDemo: true, employeeId: emp[key]!, title, dueDate: day(due), progress, status, createdById: user[approverOf[key] ?? 'meera'] ?? null, createdAt: ago(80), updates: { create: updates.map(([p, note], i) => ({ authorId: user[key] ?? user[approverOf[key] ?? 'meera'], progress: p, note, createdAt: ago(40 - i * 15) })) } } });
  await goal('dev', 'Hand over payment gateway ownership with a documented runbook', 60, 9, [[30, 'Runbook drafted.'], [60, 'Walked Aditi through the failover drill.']]);
  await goal('dev', 'Cut settlement API p95 latency below 250 ms', 100, -20, [[70, 'Connection pooling shipped.'], [100, 'p95 at 210 ms for two weeks.']]);
  await goal('sana', 'Ship UPI autopay for Lumen Retail', 80, 25, [[50, 'Mandate flow in staging.'], [80, 'Pilot with 12 stores.']]);
  await goal('sana', 'Pass the AWS Solutions Architect exam', 100, -10, [[100, 'Passed.']]);
  await goal('isha', 'Bring checkout accessibility to WCAG 2.2 AA', 45, 40, [[45, 'Audit done; fixes in progress.']]);
  await goal('rahul', 'Move CI pipelines to reusable workflows', 30, 50, [[30, 'Three of nine repositories migrated.']]);
  await goal('aditi', 'Hire two senior engineers for the platform team', 50, 60, [[50, 'One offer accepted.']]);
  await goal('tenzin', 'Reduce paging noise by half', 20, 70);

  const reviewers = new Map(people.filter((p) => p.status !== 'PRE_JOINING').map((p) => [p.key, p.manager ?? null]));
  const selfText = (name: string) => ({ achievements: `Delivered the main commitments for the half and supported the team through two releases. ${name.split(' ')[0]} took on reviews and on-call beyond the plan.`, challenges: 'Context switching between client work and platform work cost time in the second quarter.', nextGoals: 'Take a larger design responsibility and mentor one new joiner.', rating: 4 });
  const managerText = (rating: number) => ({ strengths: 'Reliable delivery and clear communication with the client team. Raises risks early.', improvements: 'Delegate more: several tasks could have gone to newer team members.', summary: 'A strong half with consistent delivery. Ready for a wider scope next cycle.', rating });
  const h1 = await db.reviewCycle.create({ data: { organizationId, isDemo: true, name: 'H1 2026 review', periodStart: day(-330), periodEnd: day(-150), selfDueDate: day(-140), managerDueDate: day(-125), status: 'CLOSED', createdById: user.ananya, launchedAt: ago(148), closedAt: ago(110) } });
  await db.review.createMany({
    data: (['dev', 'sana', 'rahul', 'aditi', 'neel', 'lakshmi'] as const).map((key, i) => ({
      cycleId: h1.id, employeeId: emp[key]!, reviewerId: reviewers.get(key) ? emp[reviewers.get(key)!]! : null, status: 'ACKNOWLEDGED' as const,
      selfEncrypted: encryptJson(selfText(nameOf[key]!)), selfSubmittedAt: ago(142), managerEncrypted: encryptJson(managerText([4, 5, 3, 4, 4, 3][i]!)), sharedAt: ago(126), acknowledgedAt: ago(120),
    })),
  });
  const h2 = await db.reviewCycle.create({ data: { organizationId, isDemo: true, name: 'H2 2026 review', periodStart: day(-150), periodEnd: day(30), selfDueDate: day(10), managerDueDate: day(24), status: 'ACTIVE', createdById: user.ananya, launchedAt: ago(5) } });
  await db.review.createMany({
    data: [...reviewers.entries()].map(([key, manager]) => {
      const base = { cycleId: h2.id, employeeId: emp[key]!, reviewerId: manager ? emp[manager]! : null };
      // A mix of stages: one shared, one waiting on the manager, one self-assessment started, the rest untouched.
      if (key === 'sana') return { ...base, status: 'SHARED' as const, selfEncrypted: encryptJson(selfText(nameOf[key]!)), selfSubmittedAt: ago(4), managerEncrypted: encryptJson(managerText(5)), sharedAt: ago(1) };
      if (key === 'dev') return { ...base, status: 'MANAGER_PENDING' as const, selfEncrypted: encryptJson(selfText(nameOf[key]!)), selfSubmittedAt: ago(2) };
      if (key === 'aditi') return { ...base, selfEncrypted: encryptJson({ ...selfText(nameOf[key]!), rating: null }) };
      return base;
    }),
  });

  // ── Policies and consent ──
  const policyDoc = (title: string, kind: 'POLICY' | 'PRIVACY', body: string) => db.policyDocument.create({ data: { organizationId, isDemo: true, title, kind, body, createdById: user.ananya, publishedAt: ago(120) } });
  const conduct = await policyDoc('Code of conduct', 'POLICY', 'We treat colleagues, customers and partners with respect.\n\n1. No harassment or discrimination of any kind.\n2. Declare conflicts of interest to your manager.\n3. Company and customer information stays confidential, including after you leave.\n4. Raise concerns with your manager or People Operations; nobody is penalised for raising one in good faith.');
  const infosec = await policyDoc('Information security policy', 'POLICY', 'Everyone is responsible for keeping company and customer data safe.\n\n1. Use two-step sign-in on every system that offers it.\n2. Lock your screen when you leave your desk.\n3. Customer data never leaves approved systems.\n4. Report a lost device or a suspected breach to IT within one hour.');
  const privacy = await policyDoc('Employee privacy notice', 'PRIVACY', 'This notice explains what personal data Halcyon Dynamics holds about you and why.\n\nWhat we hold: your contact details, identity numbers (the last four digits of Aadhaar, and PAN), bank account details, and records of your employment such as attendance, leave, pay and reviews.\n\nWhy: to employ and pay you, and to meet legal obligations such as tax and provident fund.\n\nWho sees it: People Operations and payroll, for those purposes only. Identity and bank details are encrypted, and every time someone views them it is recorded.\n\nHow long: for as long as you work here and for a limited period afterwards, after which identity and bank details are deleted.\n\nYour rights: you can ask People Operations what we hold, and to correct anything that is wrong.');
  // Mirrors DEFAULT_SETTINGS in payroll/calc.ts; the worked examples are the calculator's own output.
  const payPolicy = await policyDoc('Payroll and compensation policy', 'POLICY', "DEMO DOCUMENT. Fictional company, illustrative rates. It describes the rules NEXORA's payroll is configured with (Payroll > Settings), so a payslip can be checked by hand. Statutory amounts are estimates and must be confirmed by a payroll professional before real salaries are paid.\n\n1. Pay cycle\nSalary is paid monthly. A month's payroll is prepared by Payroll, approved by a different person (an administrator), and only then are payslips released.\n\n2. Salary structure\nEach person has a monthly gross salary with an effective date, and optionally the yearly cost-to-company (CTC) it was worked out from. CTC here means gross pay plus the employer's provident fund and ESI contributions and the gratuity set aside. Gross is split as:\n- Basic pay: 40% of gross\n- House rent allowance (HRA): 50% of basic\n- Special allowance: the remainder\n\n3. Paid days\nPaid days = calendar days employed in the month, less unpaid days. Unpaid days are days of unpaid leave and days marked absent in attendance. Every component is paid in proportion: paid days / calendar days.\n\n4. Deductions\n- Provident fund (PF): 12% of basic, on basic up to Rs 15,000 a month (so at most Rs 1,800). The company contributes the same amount on top.\n- Employee state insurance (ESI): only where monthly gross is Rs 21,000 or less. Employee 0.75%, company 3.25% of earned gross, rounded up.\n- Professional tax and labour welfare fund: these follow the state the person works in (Payroll > State rules). Karnataka and Maharashtra charge professional tax monthly; Tamil Nadu charges it half-yearly, deducted in September and March. Someone at a location with no state has the state named on their salary record.\n- Income tax (TDS): worked out each month from the whole financial year: what has been paid so far, this month, and the months still to come at the current salary, less tax already deducted, spread over the months left. You choose a regime once a year under My pay > Tax declaration. New regime: a standard deduction of Rs 75,000; no tax if the result is Rs 12,00,000 or less; otherwise slabs of 0% to Rs 4,00,000, 5% to Rs 8,00,000, 10% to Rs 12,00,000, 15% to Rs 16,00,000, 20% to Rs 20,00,000, 25% to Rs 24,00,000 and 30% above, plus 4% cess. Old regime: a standard deduction of Rs 50,000 and higher rates, but rent, investments (section 80C up to Rs 1,50,000 including provident fund), medical insurance and home loan interest that you declare come off first. Declared amounts count until January; from then only amounts Payroll has verified against a proof count. Each payslip shows how its tax was worked out.\n- Loan and advance repayments come last and never take pay below zero.\n\n5. Reimbursements and one-off items\nApproved expense claims, bonuses and one-off deductions are added to the first payroll month that is still open and appear as their own lines. A repaid expense is not income and is not taxed; a bonus is.\n\n6. Salary revisions\nA revision is recorded by Payroll with an effective date and a reason. A change during a month is paid by the day: the days before it on the old salary, the days from it on the new one. Months already paid are never changed; when an increase is backdated into them, the difference is paid as arrears with the next payroll. A change of role or grade does not change pay by itself: it creates a task for Payroll to review the salary.\n\n7. Leaving\nThe final settlement pays the last month's salary, unused earned leave (basic / 30 per day) and gratuity after 5 completed years (15 days of basic per year, on a 26-day month), less notice not served and any loan balance.\n\n8. Worked examples (30-day month, for someone in Bengaluru, in a month other than February and December)\nA. Gross Rs 60,000, full month: basic 24,000 + HRA 12,000 + special 24,000 = 60,000. PF 1,800, professional tax 200, no income tax. Net pay Rs 58,000. Cost to company Rs 61,800.\nB. Gross Rs 60,000, 2 unpaid days (28 paid): basic 22,400 + HRA 11,200 + special 22,400 = 56,000. PF 1,800, professional tax 200. Net pay Rs 54,000.\nC. Gross Rs 18,000, full month: basic 7,200 + HRA 3,600 + special 7,200. PF 864, ESI 135, no professional tax. Net pay Rs 17,001. Cost to company Rs 19,449.\nD. Gross Rs 1,50,000, full month: basic 60,000 + HRA 30,000 + special 60,000. PF 1,800, professional tax 200, income tax 12,567 (Rs 1,50,800 for the year). Net pay Rs 1,35,433.");
  // Most people have accepted everything. Dev has not yet read the security policy, and joiners have not accepted the privacy notice.
  const accepted: [string, string[]][] = [[conduct.id, Object.keys(user)], [payPolicy.id, Object.keys(user)], [infosec.id, Object.keys(user).filter((k) => k !== 'dev')], [privacy.id, Object.keys(user).filter((k) => !['diya', 'aarav'].includes(k))]];
  await db.policyAcknowledgement.createMany({ data: accepted.flatMap(([policyId, keys]) => keys.map((k) => ({ policyId, userId: user[k]!, version: 1, acknowledgedAt: ago(110) }))) });

  const counts = await Promise.all([db.employee.count({ where: { organizationId } }), db.transitionCase.count({ where: { organizationId } }), db.workflowTask.count({ where: { workflow: { transitionCase: { organizationId } } } })]);
  console.log(`Seeded Halcyon Dynamics (demo): ${counts[0]} employees, ${counts[1]} transition cases, ${counts[2]} tasks.`);
  console.log(`Demo logins use the password from SEED_PASSWORD. Accounts: ${Object.keys(user).map((k) => emailOf(nameOf[k]!)).join(', ')}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
