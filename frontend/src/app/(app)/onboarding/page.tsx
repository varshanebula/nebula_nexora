import type { Metadata } from "next";
import { OnboardingOverview } from "@/components/onboarding/overview";

export const metadata: Metadata = { title: "Onboarding" };

export default function Page() {
  return <OnboardingOverview />;
}
