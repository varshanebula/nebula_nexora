"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ApiError, errorMessage } from "./api";

/**
 * Fetches a file from the API and saves it. Unlike a plain link, a refusal shows
 * the server's reason instead of a page of JSON, and success is announced only
 * once the file has actually arrived.
 */
export async function download(path: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "NETWORK", "Can't reach the server. Check your connection and try again.");
  }
  if (!res.ok) {
    const e = (await res.json().catch(() => null))?.error;
    throw new ApiError(res.status, e?.code ?? "UNKNOWN", e?.message ?? "The file could not be produced.");
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "download";
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return name;
}

/** `run(path)` downloads; `busy` is the path in flight, for a spinner on the right button. */
export function useDownload() {
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (path: string) => {
    setBusy(path);
    try {
      toast.success(`Downloaded ${await download(path)}.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  return { run, busy };
}
