import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic routing only: sends visitors without a session cookie to /login
 * and signed-in visitors away from it. This is a convenience, not security —
 * every API route authenticates and authorises on the backend.
 */
const SESSION_COOKIE = "nexora_session";

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const hasSession = request.cookies.has(SESSION_COOKIE);

  // Invitation links are opened by people who do not have a login yet, so they need no session.
  if (pathname.startsWith("/invite/")) return NextResponse.next();
  // So are the forgotten-password pages: by definition, whoever opens them cannot sign in.
  if (pathname === "/forgot" || pathname.startsWith("/reset/")) return NextResponse.next();

  if (pathname === "/login") {
    // The API said the session is no longer valid: the cookie exists but is stale.
    // Drop it and show the sign-in page, rather than redirecting back into the app.
    if (request.nextUrl.searchParams.has("expired")) {
      const response = NextResponse.next();
      response.cookies.delete(SESSION_COOKIE);
      return response;
    }
    return hasSession ? NextResponse.redirect(new URL("/dashboard", request.url)) : NextResponse.next();
  }
  if (!hasSession) {
    const login = new URL("/login", request.url);
    if (pathname !== "/") login.searchParams.set("next", pathname + search);
    return NextResponse.redirect(login);
  }
  if (pathname === "/") return NextResponse.redirect(new URL("/dashboard", request.url));
  return NextResponse.next();
}

export const config = {
  // Everything except the API proxy, Next internals and static files.
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\.[\\w]+$).*)"],
};
