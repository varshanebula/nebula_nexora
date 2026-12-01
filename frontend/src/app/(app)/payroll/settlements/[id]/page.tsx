import type { Metadata } from "next";
import { SettlementPage } from "@/components/payroll/settlement";

export const metadata: Metadata = { title: "Final settlement" };

export default function Page() {
  return <SettlementPage />;
}
