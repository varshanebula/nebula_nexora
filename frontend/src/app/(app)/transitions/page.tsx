import type { Metadata } from "next";
import { InternalOverview } from "@/components/transitions/internal-overview";

export const metadata: Metadata = { title: "Internal moves" };

export default function Page() {
  return <InternalOverview />;
}
