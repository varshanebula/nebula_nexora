import type { Metadata } from "next";
import { TemplateEditorPage } from "@/components/templates/templates";

export const metadata: Metadata = { title: "Workflow template" };

export default function Page() {
  return <TemplateEditorPage />;
}
