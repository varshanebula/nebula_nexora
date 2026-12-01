/** Thin fetch wrapper for the NEXORA API. All data access goes through here, including the two redirects a refused request can cause. */

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    /** Per-field messages for validation errors. */
    public fields?: Record<string, string>,
  ) {
    super(message);
  }
}

interface Options {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  signal?: AbortSignal;
}

let redirecting = false;

export async function api<T>(path: string, { method = "GET", body, query, signal }: Options = {}): Promise<T> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  }
  const url = `/api${path}${params.size ? `?${params}` : ""}`;

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      signal,
      credentials: "same-origin",
      // FormData (file uploads) sets its own multipart content type.
      headers: body !== undefined && !(body instanceof FormData) ? { "content-type": "application/json" } : undefined,
      body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, "NETWORK", "Can't reach the server. Check your connection and try again.");
  }

  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);

  if (!res.ok) {
    // Session ended: go back to sign-in, remembering where the user was.
    if (res.status === 401 && !path.startsWith("/auth/") && typeof window !== "undefined" && !redirecting) {
      redirecting = true; // several requests can fail at once; navigate only once
      const next = window.location.pathname + window.location.search;
      // `expired` tells the proxy the cookie is stale, so it clears it instead of
      // bouncing us straight back here (which would loop forever).
      // Deliberate full reload: drops all cached data belonging to the ended session.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(`/login?expired=1&next=${encodeURIComponent(next)}`);
    }
    const e = data?.error;
    if (res.status === 403 && e?.code === "TWO_FACTOR_REQUIRED" && typeof window !== "undefined" && !redirecting && window.location.pathname !== "/settings") {
      redirecting = true;
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/settings?tab=security");
    }
    throw new ApiError(
      res.status,
      e?.code ?? "UNKNOWN",
      e?.message ?? (res.status >= 500 ? "The server ran into a problem. Please try again." : "Request failed."),
      e?.details?.fields,
    );
  }
  return data as T;
}

export const errorMessage = (err: unknown) =>
  err instanceof Error ? err.message : "Something went wrong. Please try again.";
