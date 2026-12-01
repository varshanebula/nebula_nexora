import type { Metadata } from "next";
import { Suspense } from "react";
import { ResetPassword } from "@/components/account/public-pages";

export const metadata: Metadata = { title: "Choose a new password", robots: { index: false } };

export default function Page() {
  return (
    // The token in the URL is request-time data.
    <Suspense>
      <ResetPassword />
    </Suspense>
  );
}
