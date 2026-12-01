"use client";

import { Download, Eye, FileText, Loader2, Paperclip, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { formatBytes, useCaseAction, type DocumentRef } from "@/lib/transitions";

const ACCEPT = ".pdf,.png,.jpg,.jpeg,.docx,.xlsx,.txt";
const kindOf = (name: string): "image" | "pdf" | null => (/\.(png|jpe?g)$/i.test(name) ? "image" : /\.pdf$/i.test(name) ? "pdf" : null);

/** Upload button for a task, a case, or proof of a personal detail. The file goes to private, encrypted storage through the API. */
export function UploadButton({
  target,
  label = "Attach file",
  size = "sm",
  accept = ACCEPT,
}: {
  target: { taskId: string } | { transitionCaseId: string } | { employeeDetailId: string };
  label?: string;
  size?: "sm" | "default";
  /** Narrower list of file types. On phones an image type also offers the camera. */
  accept?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const upload = useCaseAction((file: File) => {
    const form = new FormData();
    // Fields first: the server reads them before the file part.
    for (const [k, v] of Object.entries(target)) form.append(k, v);
    form.append("file", file);
    return api("/documents", { method: "POST", body: form });
  }, (file) => `${file.name} uploaded.`);

  return (
    <>
      <input
        ref={input}
        type="file"
        accept={accept}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) upload.mutate(file);
          e.target.value = ""; // allow choosing the same file again after an error
        }}
      />
      <Button type="button" variant="outline" size={size} disabled={upload.isPending} onClick={() => input.current?.click()}>
        {upload.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Paperclip aria-hidden />}
        {upload.isPending ? "Uploading…" : label}
      </Button>
    </>
  );
}

export function DocumentList({ documents }: { documents: DocumentRef[] }) {
  const [viewing, setViewing] = useState<DocumentRef | null>(null);
  const remove = useCaseAction((id: string) => api(`/documents/${id}`, { method: "DELETE" }), "Document removed.");
  if (!documents.length) return null;
  return (
    <>
      <ul className="flex flex-col gap-1.5">
        {documents.map((d) => (
          <li key={d.id} className="flex items-center gap-1 rounded-lg border bg-muted/40 py-1.5 pr-1.5 pl-3">
            <FileText className="mr-1.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{d.name}</p>
              <p className="truncate text-xs text-muted-foreground">
                {formatBytes(d.sizeBytes)} · {timeAgo(d.createdAt)}
                {d.uploadedBy ? ` · ${d.uploadedBy.name}` : ""}
              </p>
            </div>
            {kindOf(d.name) ? (
              <Button variant="ghost" size="icon" aria-label={`Preview ${d.name}`} onClick={() => setViewing(d)}>
                <Eye aria-hidden />
              </Button>
            ) : null}
            {/* A plain link: the browser downloads it with the session cookie. */}
            <Button variant="ghost" size="icon" nativeButton={false} render={<a href={`/api/documents/${d.id}/download`} download aria-label={`Download ${d.name}`} />}>
              <Download aria-hidden />
            </Button>
            {d.canDelete ? (
              <Button variant="ghost" size="icon" aria-label={`Remove ${d.name}`} disabled={remove.isPending} onClick={() => remove.mutate(d.id)}>
                <Trash2 aria-hidden />
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <PreviewDialog document={viewing} onClose={() => setViewing(null)} />
    </>
  );
}

/**
 * Shows a photo or PDF without leaving the page. The file is fetched with the
 * session, held in memory, and released when the viewer closes — nothing is
 * written to the device and no shareable URL is created.
 */
function PreviewDialog({ document: doc, onClose }: { document: DocumentRef | null; onClose: () => void }) {
  const [state, setState] = useState<{ id: string; url?: string; error?: string } | null>(null);
  const kind = doc ? kindOf(doc.name) : null;

  useEffect(() => {
    if (!doc) return;
    let url: string | undefined;
    let cancelled = false;
    fetch(`/api/documents/${doc.id}/preview`, { credentials: "same-origin" })
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message ?? "This file could not be opened.");
        return res.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        setState({ id: doc.id, url });
      })
      .catch((err: Error) => !cancelled && setState({ id: doc.id, error: err.message }));
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [doc]);

  const current = doc && state?.id === doc.id ? state : null;
  return (
    <Dialog open={!!doc} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="glass flex h-[min(52rem,calc(100dvh-2rem))] w-[min(64rem,calc(100vw-2rem))] max-w-none flex-col gap-3 p-4 sm:max-w-none">
        <DialogHeader className="pr-10">
          <DialogTitle className="truncate">{doc?.name}</DialogTitle>
          <DialogDescription>Viewing is recorded. Close this to remove the file from the screen.</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-lg border bg-muted/40">
          {!current ? (
            <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading preview" />
          ) : current.error ? (
            <p role="alert" className="px-6 text-center text-sm text-muted-foreground">
              {current.error}
            </p>
          ) : kind === "image" ? (
            // eslint-disable-next-line @next/next/no-img-element -- an in-memory object URL, not an optimisable asset
            <img src={current.url} alt={`Preview of ${doc?.name}`} className="max-h-full max-w-full object-contain" />
          ) : (
            <iframe src={current.url} title={`Preview of ${doc?.name}`} className="size-full rounded-lg bg-white" />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
