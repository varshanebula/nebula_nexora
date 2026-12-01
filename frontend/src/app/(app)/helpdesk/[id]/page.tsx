import type { Metadata } from "next";
import { TicketPage } from "@/components/helpdesk/helpdesk";

export const metadata: Metadata = { title: "Ticket" };

export default function Page() {
  return <TicketPage />;
}
