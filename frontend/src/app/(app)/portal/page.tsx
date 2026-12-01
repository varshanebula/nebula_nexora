import type { Metadata } from "next";
import { Workspace } from "@/components/portal/workspace";

export const metadata: Metadata = { title: "My workspace" };

export default function Page() {
  return <Workspace />;
}
