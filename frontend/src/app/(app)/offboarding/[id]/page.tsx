import type { Metadata } from "next";
import { CaseDetail } from "@/components/transitions/case-detail";

export const metadata: Metadata = { title: "Departure workspace" };

export default function Page() {
  return <CaseDetail backHref="/offboarding" backLabel="Offboarding" />;
}
