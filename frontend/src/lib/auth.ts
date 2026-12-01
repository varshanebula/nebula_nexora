"use client";

import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api } from "./api";

export type SystemRole = "ADMIN" | "HR" | "MANAGER" | "IT" | "SECURITY" | "EMPLOYEE" | "PAYROLL";

export interface Me {
  user: {
    id: string;
    name: string;
    email: string;
    systemRole: SystemRole;
    employeeId: string | null;
    jobTitle: string | null;
    avatarUrl: string | null;
    /** Capabilities granted by the backend. UI hides what the user cannot do; the API enforces it. */
    permissions: string[];
    twoFactorEnabled: boolean;
    /** The organisation requires two-step sign-in for this role and it is not set up yet. */
    mustSetUpTwoFactor: boolean;
  };
  organization: { name: string; isDemo: boolean };
  /** Optional modules the organisation has switched on. A missing entry means on. */
  modules?: Record<string, boolean>;
  /** Documents whose current version this person has not accepted. */
  policiesToRead: number;
}

const noop = () => () => {};
/** False on the server and during hydration, true afterwards. */
export const useHydrated = () => useSyncExternalStore(noop, () => true, () => false);

export function useMe() {
  const query = useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/auth/me"), staleTime: 5 * 60_000 });
  // The shell can finish loading the user before a page further down hydrates. If that page
  // rendered differently for "known user", its first client render would not match the server
  // HTML. Reporting the user as still loading until hydration is done keeps the two identical.
  const hydrated = useHydrated();
  return hydrated ? query : { ...query, data: undefined, isPending: true as boolean };
}

export function useCan(permission: string): boolean {
  return useMe().data?.user.permissions.includes(permission) ?? false;
}

/** How each permission role is named in the interface, including in role pickers. */
export const ROLE_LABEL: Record<SystemRole, string> = {
  ADMIN: "Administrator",
  HR: "People Operations",
  MANAGER: "Manager",
  IT: "IT",
  SECURITY: "Security",
  EMPLOYEE: "Employee",
  PAYROLL: "Payroll",
};
