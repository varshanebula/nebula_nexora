"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowUp, BookMarked, Loader2, MessageSquarePlus, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, errorMessage } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { DURATION, EASE } from "@/lib/motion";
import { cn } from "@/lib/utils";

interface Status {
  enabled: boolean;
  provider: string | null;
  model: string | null;
}
interface Reply {
  conversationId: string;
  answer: string;
  citations: string[];
  suggestions: { label: string; href: string }[];
  about: string;
}
interface Turn {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations?: string[];
  suggestions?: { label: string; href: string }[];
  failed?: boolean;
}
type Context = { type: "general" | "dashboard" | "case" | "employee" | "knowledge"; id?: string };

export const useAiStatus = () => useQuery({ queryKey: ["ai", "status"], queryFn: () => api<Status>("/ai/status"), staleTime: 5 * 60_000 });

/** What the assistant should look at, worked out from the page the person is on. */
function contextFor(pathname: string): { context: Context; label: string; prompts: string[] } {
  const m = /^\/(onboarding|transitions|offboarding|employees|knowledge)\/(c[a-z0-9]{10,})/.exec(pathname);
  if (m && m[1] !== "employees" && m[1] !== "knowledge") {
    const kind = m[1] === "onboarding" ? "onboarding" : m[1] === "offboarding" ? "offboarding" : "move";
    return { context: { type: "case", id: m[2] }, label: `this ${kind}`, prompts: ["Summarise where this stands", "What is blocking it, and who owns each blocker?", "What should happen next, in order?"] };
  }
  if (m?.[1] === "employees") return { context: { type: "employee", id: m[2] }, label: "this employee", prompts: ["Summarise this person's role and responsibilities", "What would need handing over if they left?"] };
  if (m?.[1] === "knowledge") return { context: { type: "knowledge", id: m[2] }, label: "this knowledge item", prompts: ["Summarise this in three lines", "What is missing that a successor would need?"] };
  if (pathname.startsWith("/dashboard")) return { context: { type: "dashboard" }, label: "your dashboard", prompts: ["What needs my attention first?", "Which transitions are at risk and why?"] };
  return { context: { type: "general" }, label: "company policies", prompts: ["What is the hybrid working policy?", "How many days of leave do I get?"] };
}

/** Answers are plain text; lines starting with "- " are shown as a list. Nothing is rendered as HTML. */
function Answer({ text }: { text: string }) {
  const blocks: { list: boolean; lines: string[] }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const list = /^[-•*]\s+/.test(line);
    const value = list ? line.replace(/^[-•*]\s+/, "") : line;
    const last = blocks.at(-1);
    if (last && last.list === list && list) last.lines.push(value);
    else blocks.push({ list, lines: [value] });
  }
  return (
    <div className="flex flex-col gap-2">
      {blocks.map((b, i) => (b.list ? <ul key={i} className="flex list-disc flex-col gap-1 pl-5">{b.lines.map((l, n) => <li key={n}>{l}</li>)}</ul> : <p key={i}>{b.lines[0]}</p>))}
    </div>
  );
}

/** The conversation itself. Used in the side panel and on the assistant page. */
export function Chat({ context, label, prompts, conversationId: initialId, initialTurns = [], onNavigate }: { context: Context; label: string; prompts: string[]; conversationId?: string; initialTurns?: Turn[]; onNavigate?: () => void }) {
  const qc = useQueryClient();
  const [turns, setTurns] = useState<Turn[]>(initialTurns);
  const [conversationId, setConversationId] = useState(initialId);
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Braces matter: recent browsers return a promise from scrollIntoView, and an effect must not return one.
    end.current?.scrollIntoView({ block: "end" });
  }, [turns]);

  const ask = useMutation({
    mutationFn: (message: string) => api<Reply>("/ai/chat", { method: "POST", body: { conversationId, message, context } }),
    onMutate: (message) => setTurns((t) => [...t, { id: crypto.randomUUID(), role: "user", content: message }]),
    onSuccess: (r) => {
      setConversationId(r.conversationId);
      setTurns((t) => [...t, { id: crypto.randomUUID(), role: "assistant", content: r.answer, citations: r.citations, suggestions: r.suggestions }]);
      void qc.invalidateQueries({ queryKey: ["ai", "conversations"] });
    },
    onError: (err) => setTurns((t) => [...t, { id: crypto.randomUUID(), role: "assistant", content: errorMessage(err), failed: true }]),
  });
  const send = (message: string) => {
    const m = message.trim();
    if (!m || ask.isPending) return;
    setText("");
    ask.mutate(m);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3" aria-live="polite">
        {turns.length === 0 ? (
          <div className="flex h-full flex-col justify-end gap-3 pb-2">
            <p className="text-sm text-muted-foreground">
              Ask about <span className="font-medium text-foreground">{label}</span>. I only use what you can already see here, and I can suggest but never change anything.
            </p>
            <div className="flex flex-col gap-2">
              {prompts.map((p) => (
                <button key={p} type="button" onClick={() => send(p)} className="min-h-11 rounded-xl border bg-card/50 px-3 py-2 text-left text-sm transition-colors duration-150 hover:bg-accent">
                  {p}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <ol className="flex flex-col gap-3">
            {turns.map((t) => (
              <motion.li key={t.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: DURATION.ui, ease: EASE }} className={cn("flex", t.role === "user" ? "justify-end" : "justify-start")}>
                <div className={cn("max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm", t.role === "user" ? "bg-primary text-primary-foreground" : t.failed ? "border border-destructive/40 bg-destructive/10 text-destructive" : "border bg-card")}>
                  <span className="sr-only">{t.role === "user" ? "You: " : "Assistant: "}</span>
                  {t.role === "user" ? <p className="whitespace-pre-wrap">{t.content}</p> : <Answer text={t.content} />}
                  {t.citations?.length ? (
                    <p className="mt-2 flex flex-wrap items-center gap-1.5 border-t pt-2 text-xs text-muted-foreground">
                      <BookMarked className="size-3.5" aria-hidden />
                      From policy:
                      {t.citations.map((c) => <span key={c} className="rounded-full bg-muted px-2 py-0.5 font-medium text-foreground">{c}</span>)}
                    </p>
                  ) : null}
                  {t.suggestions?.length ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {t.suggestions.map((s) => (
                        <Link key={s.href} href={s.href} onClick={onNavigate} className="rounded-full border px-2.5 py-1 text-xs font-medium transition-colors duration-150 hover:bg-accent">
                          {s.label}
                        </Link>
                      ))}
                    </div>
                  ) : null}
                </div>
              </motion.li>
            ))}
            {ask.isPending ? (
              <li className="flex justify-start" role="status">
                <span className="flex items-center gap-2 rounded-2xl border bg-card px-3.5 py-2.5 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                  Thinking…
                </span>
              </li>
            ) : null}
          </ol>
        )}
        <div ref={end} />
      </div>
      <form className="border-t p-3" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <div className="flex items-end gap-2 rounded-xl border bg-background/60 p-1.5 focus-within:border-ring">
          <textarea
            rows={1}
            aria-label="Ask the assistant"
            placeholder={`Ask about ${label}…`}
            maxLength={2000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }}
            className="max-h-32 min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground"
          />
          <Button type="submit" size="icon-lg" aria-label="Send" disabled={!text.trim() || ask.isPending}>
            <ArrowUp aria-hidden />
          </Button>
        </div>
        <p className="mt-1.5 px-1 text-[0.6875rem] text-muted-foreground">AI can be wrong. Check anything important against the record.</p>
      </form>
    </div>
  );
}

function NotConfigured() {
  return (
    <EmptyState
      icon={Sparkles}
      title="The assistant is not switched on"
      description="NEXORA works fully without it. To enable it, an administrator adds an AI provider and key to the server settings (AI_PROVIDER and AI_API_KEY) and restarts the API."
    />
  );
}

/** Top-bar button that opens the assistant in a side panel, aware of the current page. */
export function AssistantButton() {
  const pathname = usePathname();
  const status = useAiStatus();
  const [open, setOpen] = useState(false);
  // A new conversation for each page the panel is opened on.
  const [session, setSession] = useState(0);
  const here = contextFor(pathname);

  return (
    <>
      <Tooltip>
        <TooltipTrigger render={<Button variant="ghost" size="icon-lg" aria-label="Open assistant" onClick={() => setOpen(true)} />}>
          <Sparkles aria-hidden />
        </TooltipTrigger>
        <TooltipContent>Assistant</TooltipContent>
      </Tooltip>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="glass w-full gap-0 p-0 sm:max-w-md">
          <div className="flex items-center justify-between gap-2 border-b py-3 pr-12 pl-4">
            <div className="min-w-0">
              <SheetTitle className="flex items-center gap-2">
                <Sparkles className="size-4 text-primary" aria-hidden />
                Assistant
              </SheetTitle>
              <SheetDescription className="truncate text-xs">Looking at {here.label}</SheetDescription>
            </div>
            {status.data?.enabled ? (
              <div className="flex shrink-0 gap-1">
                <Button variant="ghost" size="sm" onClick={() => setSession((s) => s + 1)}>
                  <MessageSquarePlus aria-hidden />
                  New
                </Button>
                <Button variant="ghost" size="sm" nativeButton={false} render={<Link href="/assistant" />} onClick={() => setOpen(false)}>
                  History
                </Button>
              </div>
            ) : null}
          </div>
          {status.isPending ? (
            <div className="p-4"><Skeleton className="h-40 w-full" /></div>
          ) : status.data?.enabled ? (
            <AnimatePresence mode="wait">
              <Chat key={`${pathname}:${session}`} {...here} onNavigate={() => setOpen(false)} />
            </AnimatePresence>
          ) : (
            <NotConfigured />
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}

// ── Assistant page: past conversations ──

interface ConversationSummary {
  id: string;
  title: string;
  contextRef: string | null;
  updatedAt: string;
  messages: number;
}
interface Conversation {
  id: string;
  title: string;
  contextRef: string | null;
  messages: { id: string; role: "USER" | "ASSISTANT"; content: string }[];
}
const ABOUT: Record<string, string> = { case: "a transition", employee: "an employee", knowledge: "a knowledge item", dashboard: "the dashboard", general: "company policies" };

export function AssistantPage() {
  const qc = useQueryClient();
  const status = useAiStatus();
  const [selected, setSelected] = useState<string | "new">("new");
  const list = useQuery({ queryKey: ["ai", "conversations"], queryFn: () => api<ConversationSummary[]>("/ai/conversations"), enabled: !!status.data?.enabled });
  const open = useQuery({ queryKey: ["ai", "conversation", selected], queryFn: () => api<Conversation>(`/ai/conversations/${selected}`), enabled: selected !== "new" });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/ai/conversations/${id}`, { method: "DELETE" }),
    onSuccess: (_d, id) => {
      if (selected === id) setSelected("new");
      void qc.invalidateQueries({ queryKey: ["ai", "conversations"] });
    },
  });

  if (status.isPending) return <Skeleton className="h-96 w-full rounded-2xl" />;
  if (!status.data?.enabled) return (<><PageHeader title="Assistant" /><div className="panel"><NotConfigured /></div></>);

  const [type, id] = (open.data?.contextRef ?? "general").split(":");
  const context = { type: (type ?? "general") as Context["type"], id };
  return (
    <>
      <PageHeader title="Assistant" description="Ask about policies or your work, and pick up earlier conversations. To ask about a specific record, open it and use the assistant button in the top bar." />
      <div className="grid grid-cols-1 gap-5 *:min-w-0 lg:grid-cols-[18rem_1fr]">
        <aside className="panel h-fit p-2">
          <Button variant={selected === "new" ? "secondary" : "ghost"} className="w-full justify-start" onClick={() => setSelected("new")}>
            <MessageSquarePlus aria-hidden />
            New conversation
          </Button>
          {list.isPending ? (
            <Skeleton className="mt-2 h-24 w-full" />
          ) : list.data?.length ? (
            <ul className="mt-2 flex max-h-[28rem] flex-col gap-0.5 overflow-y-auto">
              {list.data.map((c) => (
                <li key={c.id} className="group relative">
                  <button type="button" aria-current={selected === c.id} onClick={() => setSelected(c.id)} className={cn("flex min-h-11 w-full flex-col rounded-lg py-1.5 pr-10 pl-2.5 text-left transition-colors duration-150", selected === c.id ? "bg-accent" : "hover:bg-accent/50")}>
                    <span className="truncate text-sm font-medium">{c.title}</span>
                    <span className="truncate text-xs text-muted-foreground">About {ABOUT[(c.contextRef ?? "general").split(":")[0] ?? "general"]} · {timeAgo(c.updatedAt)}</span>
                  </button>
                  <Button variant="ghost" size="icon" className="absolute top-1.5 right-1" aria-label={`Delete conversation: ${c.title}`} disabled={remove.isPending} onClick={() => remove.mutate(c.id)}>
                    <Trash2 aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-2.5 py-3 text-xs text-muted-foreground">Your conversations will be listed here. Only you can see them.</p>
          )}
        </aside>
        <section className="panel flex h-[min(40rem,calc(100dvh-14rem))] flex-col overflow-hidden">
          {selected === "new" ? (
            <Chat key="new" context={{ type: "general" }} label="company policies" prompts={["What is the hybrid working policy?", "What should a new joiner bring on day one?", "How many days of leave do I get?"]} />
          ) : open.isPending ? (
            <div className="p-4"><Skeleton className="h-40 w-full" /></div>
          ) : open.error ? (
            <EmptyState icon={Sparkles} title="Conversation not found" description="It may have been deleted." />
          ) : (
            <Chat key={open.data.id} context={context} label={ABOUT[context.type] ?? "your work"} prompts={[]} conversationId={open.data.id} initialTurns={open.data.messages.map((m) => ({ id: m.id, role: m.role === "USER" ? "user" : "assistant", content: m.content }))} />
          )}
        </section>
      </div>
    </>
  );
}
