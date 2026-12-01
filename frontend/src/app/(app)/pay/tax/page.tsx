import type { Metadata } from "next";
import { MyTax } from "@/components/payroll/tax";

export const metadata: Metadata = { title: "Tax declaration" };

export default function Page() {
  return <MyTax />;
}
