import type { Metadata } from "next";
import { NewKnowledge } from "@/components/knowledge/knowledge";

export const metadata: Metadata = { title: "Capture knowledge" };

export default function Page() {
  return <NewKnowledge />;
}
