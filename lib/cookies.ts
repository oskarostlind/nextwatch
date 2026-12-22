/** Ren cookie-helper utan next/server-imports (undviker Turbopack-exportproblem). */

/** Ny identitet som väntar på att en fetch ska bekräfta att nw_uid saknas (middleware.ts). */
export const PENDING_UID_COOKIE = "nw_uid_pending";

export function sessionCookieOpts(maxAge: number, httpOnly = true) {
  const secure = process.env.NODE_ENV === "production";
  return { httpOnly, sameSite: "lax" as const, secure, path: "/", maxAge };
}
