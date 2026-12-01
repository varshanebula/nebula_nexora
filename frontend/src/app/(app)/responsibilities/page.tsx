import type { Metadata } from "next";
import { ResponsibilityDirectory } from "@/components/responsibilities/directory";

export const metadata: Metadata = { title: "Responsibilities" };

export default function Page() {
  return <ResponsibilityDirectory />;
}
