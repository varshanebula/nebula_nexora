import type { Metadata } from "next";
import { CaseDetail } from "@/components/transitions/case-detail";

export const metadata: Metadata = { title: "Internal move" };

export default function Page() {
  return <CaseDetail backHref="/transitions" backLabel="Internal moves" />;
}
