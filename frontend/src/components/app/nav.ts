import { ArrowLeftRight, Banknote, Landmark, LifeBuoy, ReceiptText, Settings, Target, BookOpen, ChartColumn, Clock, FolderKanban, LayoutDashboard, Palmtree, Timer, LayoutTemplate, ListChecks, Sparkles, UserMinus, UserPlus, Users, type LucideIcon } from "lucide-react";
import type { SystemRole } from "@/lib/auth";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Roles that never see this item. The server enforces access regardless, and scopes lists to each person's own cases. */
  hideFor?: SystemRole[];
  /** If set, only these roles see the item in the menu. */
  showFor?: SystemRole[];
  /** The optional module this page belongs to. Hidden when the organisation has switched that module off. */
  module?: string;
  /** Also shown to anyone, whatever their role, who has something of their own there: their onboarding, a move or a departure. */
  whenInTransition?: boolean;
}

/**
 * Primary navigation, filtered by role and by what the person has of their own. A module is listed here only once its pages exist,
 * so the sidebar never leads to a dead end.
 */
export const NAV: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/portal", label: "My workspace", icon: Sparkles, showFor: ["EMPLOYEE"], whenInTransition: true },
  { href: "/attendance", label: "Attendance", icon: Clock, module: "attendance" },
  { href: "/leave", label: "Leave", icon: Palmtree, module: "leave" },
  { href: "/timesheets", label: "Timesheets", icon: Timer, module: "timesheets" },
  { href: "/projects", label: "Projects", icon: FolderKanban, module: "projects" },
  { href: "/pay", label: "My pay", icon: Banknote, module: "payroll" },
  { href: "/expenses", label: "Expenses", icon: ReceiptText, module: "expenses" },
  { href: "/performance", label: "Performance", icon: Target, module: "performance" },
  { href: "/helpdesk", label: "Helpdesk", icon: LifeBuoy, module: "helpdesk" },
  { href: "/payroll", label: "Payroll", icon: Landmark, showFor: ["ADMIN", "HR", "PAYROLL"], module: "payroll" },
  { href: "/employees", label: "Employees", icon: Users, hideFor: ["EMPLOYEE"] },
  { href: "/onboarding", label: "Onboarding", icon: UserPlus, hideFor: ["EMPLOYEE"] },
  { href: "/transitions", label: "Transitions", icon: ArrowLeftRight, hideFor: ["EMPLOYEE"] },
  { href: "/offboarding", label: "Offboarding", icon: UserMinus, hideFor: ["EMPLOYEE", "PAYROLL"] },
  { href: "/responsibilities", label: "Responsibilities", icon: ListChecks },
  { href: "/knowledge", label: "Knowledge", icon: BookOpen },
  { href: "/analytics", label: "Analytics", icon: ChartColumn, showFor: ["ADMIN", "HR"], module: "analytics" },
  { href: "/templates", label: "Templates", icon: LayoutTemplate, showFor: ["ADMIN", "HR", "MANAGER"] },
  { href: "/settings", label: "Settings", icon: Settings },
];

export const visibleFor = (role: SystemRole | undefined, hasOwnWorkspace = false, modules: Record<string, boolean> = {}) =>
  NAV.filter((item) => !(item.module && modules[item.module] === false)).filter((item) => !role || (item.whenInTransition && hasOwnWorkspace) || (!item.hideFor?.includes(role) && (!item.showFor || item.showFor.includes(role))));

export const isActive = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);
