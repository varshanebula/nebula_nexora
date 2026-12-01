import type { Metadata } from "next";
import { PayslipView } from "@/components/payroll/my-pay";

export const metadata: Metadata = { title: "Payslip" };

export default function Page() {
  return <PayslipView backHref="/payroll" backLabel="Payroll" />;
}
