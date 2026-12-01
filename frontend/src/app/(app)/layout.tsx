import { Suspense } from "react";
import { AppShell } from "@/components/app/app-shell";

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    // The shell reads the current path, which is request-time data on dynamic routes.
    <Suspense>
      <AppShell>{children}</AppShell>
    </Suspense>
  );
}
