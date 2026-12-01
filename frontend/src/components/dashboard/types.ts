import type { ReadinessStatus, TransitionType } from "@/lib/labels";

export interface EmployeeRef {
  id: string;
  fullName: string;
  jobTitle: string;
  avatarUrl: string | null;
  department: string | null;
}

export interface DashboardData {
  horizonDays: number;
  stats: {
    activeTransitions: number;
    upcomingJoiners: number;
    readyToJoin: number;
    atRisk: number;
    blocked: number;
    upcomingDepartures: number;
    internalTransfers: number;
    knowledgeHandoversPending: number;
    criticalWithoutSuccessor: number;
  };
  readiness: {
    distribution: Record<ReadinessStatus, number>;
    cases: {
      id: string;
      type: TransitionType;
      employee: EmployeeRef;
      targetDate: string;
      score: number;
      status: ReadinessStatus;
      daysToTarget: number;
      completedTasks: number;
      totalTasks: number;
    }[];
  };
  timeline: { caseId: string; type: TransitionType; status: "ACTIVE" | "PENDING_APPROVAL"; date: string; employee: EmployeeRef }[];
  issues: {
    taskId: string;
    taskTitle: string;
    reason: string;
    severity: "critical" | "high" | "low";
    ownerRole: string;
    responsible: string | null;
    dependencyChain: string[];
    caseId: string;
    caseType: TransitionType;
    employee: { id: string; fullName: string };
  }[];
  approvals: {
    caseId: string;
    type: TransitionType;
    internalKind: string | null;
    targetDate: string;
    requestedAt: string;
    employee: EmployeeRef;
  }[];
  activity: { id: string; summary: string; action: string; actorName: string; employeeId: string | null; createdAt: string }[];
  myTasks: {
    id: string;
    title: string;
    status: "PENDING" | "IN_PROGRESS" | "BLOCKED";
    dueDate: string;
    isCritical: boolean;
    caseId: string;
    caseType: TransitionType;
    employee: { id: string; fullName: string };
  }[];
}
