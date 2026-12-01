import type { Metadata } from "next";
import { EditEmployee } from "@/components/employees/edit-employee";

export const metadata: Metadata = { title: "Edit employee" };

export default function EditEmployeePage() {
  return <EditEmployee />;
}
