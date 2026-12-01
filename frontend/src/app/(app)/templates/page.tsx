import type { Metadata } from "next";
import { TemplateDirectory } from "@/components/templates/templates";

export const metadata: Metadata = { title: "Workflow templates" };

export default function Page() {
  return <TemplateDirectory />;
}
