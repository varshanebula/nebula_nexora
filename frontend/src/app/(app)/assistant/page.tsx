import type { Metadata } from "next";
import { AssistantPage } from "@/components/ai/assistant";

export const metadata: Metadata = { title: "Assistant" };

export default function Page() {
  return <AssistantPage />;
}
