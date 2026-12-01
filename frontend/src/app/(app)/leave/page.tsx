import type { Metadata } from "next";
import { Leave } from "@/components/leave/leave";

export const metadata: Metadata = { title: "Leave" };

export default function Page() {
  return <Leave />;
}
