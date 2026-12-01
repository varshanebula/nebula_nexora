"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import type { ReadinessStatus, TransitionType } from "./labels";

export type EmploymentStatus = "PRE_JOINING" | "ACTIVE" | "ON_NOTICE" | "DEPARTED";

export const EMPLOYMENT_STATUS: Record<EmploymentStatus, { label: string; className: string }> = {
  PRE_JOINING: { label: "Joining", className: "bg-electric/12 text-electric" },
  ACTIVE: { label: "Active", className: "bg-status-ready/12 text-status-ready" },
  ON_NOTICE: { label: "On notice", className: "bg-status-risk/12 text-status-risk" },
  DEPARTED: { label: "Departed", className: "bg-muted text-muted-foreground" },
};
export const EMPLOYMENT_TYPE: Record<string, string> = { FULL_TIME: "Full-time", PART_TIME: "Part-time", CONTRACT: "Contract", INTERN: "Intern" };
export const WORK_MODE: Record<string, string> = { ONSITE: "On-site", HYBRID: "Hybrid", REMOTE: "Remote" };

export interface EmployeeListItem {
  id: string;
  employeeCode: string;
  fullName: string;
  email: string;
  avatarUrl: string | null;
  jobTitle: string;
  location: string;
  workMode: string;
  employmentType: string;
  joiningDate: string;
  status: EmploymentStatus;
  isDemo: boolean;
  department: { id: string; name: string } | null;
  manager: { id: string; fullName: string } | null;
}

export interface EmployeeOptions {
  departments: { id: string; name: string }[];
  roles: { id: string; title: string; departmentId: string | null; requirements: { kind: "ACCESS" | "EQUIPMENT" | "TRAINING"; name: string }[] }[];
  locations: string[];
  people: { id: string; fullName: string; jobTitle: string }[];
}

interface PersonRef {
  id: string;
  fullName: string;
  jobTitle: string;
  avatarUrl: string | null;
}

export interface EmployeeProfile extends Omit<EmployeeListItem, "manager"> {
  departmentId: string | null;
  roleId: string | null;
  managerId: string | null;
  lastWorkingDay: string | null;
  skills: string[];
  role: { id: string; title: string; level: string | null; requirements: { kind: "ACCESS" | "EQUIPMENT" | "TRAINING"; name: string }[] } | null;
  manager: PersonRef | null;
  reports: (PersonRef & { status: EmploymentStatus })[];
  responsibilities: {
    id: string;
    name: string;
    description: string | null;
    priority: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
    frequency: string;
    associatedProjects: string[];
    associatedSystems: string[];
    handoverStatus: string;
    needsDocumentation: boolean;
    proposedSuccessor: { id: string; fullName: string } | null;
  }[];
  knowledgeOwned: { id: string; title: string; type: string; status: string; updatedAt: string; successor: { id: string; fullName: string } | null }[];
  documents: { id: string; name: string; mimeType: string; sizeBytes: number; createdAt: string; uploadedBy: { name: string } | null }[];
  transitions: {
    id: string;
    type: TransitionType;
    internalKind: string | null;
    departureType: string | null;
    status: "DRAFT" | "PENDING_APPROVAL" | "ACTIVE" | "COMPLETED" | "CANCELLED";
    targetDate: string;
    createdAt: string;
    completedAt: string | null;
    fromJobTitle: string | null;
    toJobTitle: string | null;
    fromDepartment: string | null;
    toDepartment: string | null;
    totalTasks: number;
    completedTasks: number;
    readiness: { score: number; status: ReadinessStatus; blockers: number; risks: number } | null;
  }[];
  activity: { id: string; summary: string; action: string; createdAt: string; actorName: string }[];
  canEdit: boolean;
  canDelete: boolean;
  personalEmail: string | null;
  hasLogin: boolean;
  inviteExpiresAt: string | null;
  canInvite: boolean;
  canSeeDetails: boolean;
  updatedAt: string;
}

export const useEmployeeOptions = () =>
  useQuery({ queryKey: ["employees", "options"], queryFn: () => api<EmployeeOptions>("/employees/options"), staleTime: 5 * 60_000 });

export const useEmployee = (id: string) =>
  useQuery({ queryKey: ["employees", "detail", id], queryFn: () => api<EmployeeProfile>(`/employees/${id}`), enabled: !!id });
