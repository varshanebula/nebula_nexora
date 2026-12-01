import type { Metadata } from "next";
import { CaseDetail } from "@/components/transitions/case-detail";

export const metadata: Metadata = { title: "Onboarding" };

export default function Page() {
  return <CaseDetail backHref="/onboarding" backLabel="Onboarding" />;
}
