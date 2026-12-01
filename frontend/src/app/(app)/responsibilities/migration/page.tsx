import type { Metadata } from "next";
import { MigrationWorkspace } from "@/components/responsibilities/directory";

export const metadata: Metadata = { title: "Responsibility migration" };

export default function Page() {
  return <MigrationWorkspace />;
}
