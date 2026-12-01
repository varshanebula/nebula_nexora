import type { Metadata } from "next";
import { Suspense } from "react";
import { AcceptInvite } from "./accept";

export const metadata: Metadata = { title: "Set up your account", robots: { index: false } };

export default function Page() {
  return (
    // The token in the URL is request-time data.
    <Suspense>
      <AcceptInvite />
    </Suspense>
  );
}
