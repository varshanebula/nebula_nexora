import type { Metadata } from "next";
import { PayrollRun } from "@/components/payroll/run";

export const metadata: Metadata = { title: "Payroll run" };

export default function Page() {
  return <PayrollRun />;
}
