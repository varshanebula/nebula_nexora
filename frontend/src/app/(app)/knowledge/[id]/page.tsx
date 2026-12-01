import type { Metadata } from "next";
import { KnowledgeDetailPage } from "@/components/knowledge/knowledge";

export const metadata: Metadata = { title: "Knowledge" };

export default function Page() {
  return <KnowledgeDetailPage />;
}
