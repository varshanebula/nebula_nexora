"use client";

import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { Loader2, Search as SearchIcon, SearchX } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { PersonAvatar } from "@/components/shared/person-avatar";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api";
import { DURATION, EASE } from "@/lib/motion";
import { cn } from "@/lib/utils";

interface SearchResult {
  employees: { id: string; fullName: string; jobTitle: string; avatarUrl: string | null; employeeCode: string; department: string | null }[];
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

/** Combobox-style search over everything the user is allowed to see. */
function SearchBox({ autoFocus, onDone, shortcut }: { autoFocus?: boolean; onDone?: () => void; shortcut?: boolean }) {
  const router = useRouter();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const q = useDebounced(text.trim(), 200);

  const { data, isFetching, error } = useQuery({
    queryKey: ["search", q],
    queryFn: ({ signal }) => api<SearchResult>("/search", { query: { q }, signal }),
    enabled: q.length > 0,
    placeholderData: (prev) => prev,
  });
  const results = q ? (data?.employees ?? []) : [];
  const showPanel = open && text.trim().length > 0;

  // Ctrl/Cmd+K focuses search from anywhere.
  useEffect(() => {
    if (!shortcut) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcut]);

  function go(id: string) {
    setOpen(false);
    setText("");
    onDone?.();
    router.push(`/employees/${id}`);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      setOpen(false);
      inputRef.current?.blur();
    } else if (e.key === "ArrowDown" && results.length) {
      e.preventDefault();
      setHighlight((h) => (h + 1) % results.length);
    } else if (e.key === "ArrowUp" && results.length) {
      e.preventDefault();
      setHighlight((h) => (h - 1 + results.length) % results.length);
    } else if (e.key === "Enter" && results[highlight]) {
      e.preventDefault();
      go(results[highlight].id);
    }
  }

  return (
    <div className="relative w-full" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <input
        ref={inputRef}
        type="search"
        role="combobox"
        aria-label="Search employees"
        aria-expanded={showPanel}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showPanel && results[highlight] ? `${listId}-${highlight}` : undefined}
        autoFocus={autoFocus}
        autoComplete="off"
        placeholder="Search employees…"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setHighlight(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className="h-10 w-full rounded-xl border border-transparent bg-muted/70 pr-14 pl-9 text-sm transition-colors duration-150 outline-none placeholder:text-muted-foreground focus:border-ring focus:bg-background pointer-coarse:h-11 [&::-webkit-search-cancel-button]:hidden"
      />
      <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted-foreground">
        {isFetching && q ? (
          <Loader2 className="size-4 animate-spin" aria-label="Searching" />
        ) : shortcut ? (
          <kbd className="hidden rounded-md border px-1.5 py-0.5 font-sans text-[0.65rem] font-medium md:inline">Ctrl K</kbd>
        ) : null}
      </span>

      <AnimatePresence>
        {showPanel ? (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4, transition: { duration: DURATION.hover } }}
            transition={{ duration: DURATION.ui, ease: EASE }}
            className="glass absolute inset-x-0 top-full z-50 mt-2 overflow-hidden rounded-xl bg-popover/95! p-1.5"
          >
            <ul id={listId} role="listbox" aria-label="Search results">
              {results.map((e, i) => (
                <li
                  key={e.id}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === highlight}
                  // mousedown (not click) so the input's blur does not close the list first
                  onMouseDown={(ev) => {
                    ev.preventDefault();
                    go(e.id);
                  }}
                  onMouseEnter={() => setHighlight(i)}
                  className={cn("flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2.5 py-1.5", i === highlight && "bg-accent")}
                >
                  <PersonAvatar name={e.fullName} src={e.avatarUrl} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{e.fullName}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {e.jobTitle}
                      {e.department ? ` · ${e.department}` : ""}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{e.employeeCode}</span>
                </li>
              ))}
            </ul>
            {results.length === 0 ? (
              <p role="status" className="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground">
                {error ? (
                  errorMessage(error)
                ) : isFetching || q !== text.trim() ? (
                  "Searching…"
                ) : (
                  <>
                    <SearchX className="size-4" aria-hidden /> No employees match “{q}”.
                  </>
                )}
              </p>
            ) : null}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/** Inline on desktop; an icon that opens a dialog on small screens. */
export function GlobalSearch() {
  const [dialogOpen, setDialogOpen] = useState(false);
  return (
    <>
      <div className="hidden max-w-md flex-1 md:block">
        <SearchBox shortcut />
      </div>
      <Button variant="ghost" size="icon-lg" className="md:hidden" aria-label="Search" onClick={() => setDialogOpen(true)}>
        <SearchIcon aria-hidden />
      </Button>
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="glass top-4 translate-y-0 overflow-visible sm:max-w-md" showCloseButton={false}>
          <DialogTitle className="sr-only">Search</DialogTitle>
          <DialogDescription className="sr-only">Search employees by name, email, title or employee ID.</DialogDescription>
          <SearchBox autoFocus onDone={() => setDialogOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}
