import type { Metadata } from "next";
import { EditKnowledge } from "@/components/knowledge/knowledge";

export const metadata: Metadata = { title: "Revise answers" };

export default function Page() {
  return <EditKnowledge />;
}
