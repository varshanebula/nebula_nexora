import type { Metadata } from "next";
import { MySettlement } from "@/components/payroll/settlement";

export const metadata: Metadata = { title: "My settlement" };

export default function Page() {
  return <MySettlement />;
}
