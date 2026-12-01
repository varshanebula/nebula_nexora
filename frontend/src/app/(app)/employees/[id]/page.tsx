import type { Metadata } from "next";
import { EmployeeProfile } from "@/components/employees/profile";

export const metadata: Metadata = { title: "Employee" };

export default function EmployeePage() {
  return <EmployeeProfile />;
}
