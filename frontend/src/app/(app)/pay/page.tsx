import type { Metadata } from "next";
import { MyPay } from "@/components/payroll/my-pay";

export const metadata: Metadata = { title: "My pay" };

export default function Page() {
  return <MyPay />;
}
