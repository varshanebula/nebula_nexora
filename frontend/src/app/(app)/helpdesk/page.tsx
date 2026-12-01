import type { Metadata } from "next";
import { Helpdesk } from "@/components/helpdesk/helpdesk";

export const metadata: Metadata = { title: "Helpdesk" };

export default function Page() {
  return <Helpdesk />;
}
