import type { Metadata } from "next";
import { Timesheets } from "@/components/timesheets/timesheets";

export const metadata: Metadata = { title: "Timesheets" };

export default function Page() {
  return <Timesheets />;
}
