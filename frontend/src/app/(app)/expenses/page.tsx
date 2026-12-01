import type { Metadata } from "next";
import { Expenses } from "@/components/expenses/expenses";

export const metadata: Metadata = { title: "Expenses" };

export default function Page() {
  return <Expenses />;
}
