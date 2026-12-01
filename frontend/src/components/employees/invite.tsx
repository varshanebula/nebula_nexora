"use client";

import { Check, Copy, Loader2, MailPlus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useCaseAction } from "@/lib/transitions";

interface Invite {
  link: string;
  expiresAt: string;
  emailedTo: string | null;
  signInEmail: string;
}

/** Creates a one-time portal link for an employee and shows it once so it can be sent to them. */
export function InviteButton({ employeeId, name, pending, size = "lg" }: { employeeId: string; name: string; pending?: boolean; size?: "lg" | "sm" }) {
  const [invite, setInvite] = useState<Invite | null>(null);
  const [copied, setCopied] = useState(false);
  const create = useCaseAction(() => api<Invite>(`/employees/${employeeId}/invite`, { method: "POST" }));

  async function copy() {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the field is selectable, so the link can still be copied by hand.
    }
  }

  return (
    <>
      <Button variant="outline" size={size} disabled={create.isPending} onClick={() => create.mutate(undefined, { onSuccess: (v) => { setInvite(v as Invite); setCopied(false); } })}>
        {create.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <MailPlus aria-hidden />}
        {pending ? "New invitation link" : "Invite to portal"}
      </Button>
      <Dialog open={!!invite} onOpenChange={(o) => !o && setInvite(null)}>
        <DialogContent className="glass sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Invitation for {name}</DialogTitle>
            <DialogDescription>
              {invite?.emailedTo ? `Emailed to ${invite.emailedTo}. You can also send the link yourself.` : "Email delivery is not set up, so send this link to them yourself."} It lets them choose a password, works once, and expires on {invite ? formatDate(invite.expiresAt) : ""}.
            </DialogDescription>
          </DialogHeader>
          <div className="flex gap-2">
            <Input readOnly aria-label="Invitation link" className="h-10 font-mono text-xs" value={invite?.link ?? ""} onFocus={(e) => e.currentTarget.select()} />
            <Button className="h-10 shrink-0" onClick={copy}>
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
            <li>They will sign in afterwards with {invite?.signInEmail}.</li>
            <li>Treat the link like a password: anyone who has it can set up this account. It is shown only now.</li>
            <li>Creating a new link cancels this one.</li>
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setInvite(null)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
