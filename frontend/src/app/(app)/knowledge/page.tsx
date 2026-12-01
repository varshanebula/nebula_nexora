import type { Metadata } from "next";
import { KnowledgeDirectory } from "@/components/knowledge/knowledge";

export const metadata: Metadata = { title: "Knowledge" };

export default function Page() {
  return <KnowledgeDirectory />;
}
