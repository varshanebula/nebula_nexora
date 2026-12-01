import type { Metadata } from "next";
import { ReviewPage } from "@/components/performance/review";

export const metadata: Metadata = { title: "Review" };

export default function Page() {
  return <ReviewPage />;
}
