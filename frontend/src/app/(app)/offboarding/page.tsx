import type { Metadata } from "next";
import { OffboardingOverview } from "@/components/offboarding/overview";

export const metadata: Metadata = { title: "Offboarding" };

export default function Page() {
  return <OffboardingOverview />;
}
