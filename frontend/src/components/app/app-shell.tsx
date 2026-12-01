"use client";

import { useState } from "react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useStoredFlag } from "@/lib/use-stored-flag";
import { Logo } from "./logo";
import { NavLinks, Sidebar } from "./sidebar";
import { Topbar } from "./topbar";

const STORAGE_KEY = "nexora.sidebar.collapsed";

export function AppShell({ children }: { children: React.ReactNode }) {
  // The sidebar preference is remembered on this device.
  const [collapsed, toggle] = useStoredFlag(STORAGE_KEY);
  const [drawerOpen, setDrawerOpen] = useState(false);

  return (
    <div className="flex min-h-dvh">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground"
      >
        Skip to content
      </a>
      <Sidebar collapsed={collapsed} onToggle={toggle} />

      {/* Mobile and tablet: navigation lives in a drawer that scrolls. */}
      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent side="left" className="glass w-72 gap-0 p-3">
          <SheetTitle className="flex h-12 items-center px-2">
            <Logo />
          </SheetTitle>
          <SheetDescription className="sr-only">Main navigation</SheetDescription>
          <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
            <NavLinks layoutId="nav-active-mobile" onNavigate={() => setDrawerOpen(false)} />
          </div>
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar onOpenNav={() => setDrawerOpen(true)} />
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[88rem] flex-1 px-4 py-6 outline-none sm:px-6 lg:px-8">
          {children}
        </main>
      </div>
    </div>
  );
}
