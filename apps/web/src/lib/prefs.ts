/** Where the app keeps the viewer's choices (shared by the server layout and the client providers). */

export type Role = "posting" | "training";

/** The chosen role: in localStorage and a cookie, so the server renders the right menu. */
export const ROLE_KEY = "patchwork.role";

export function parseRole(value: string | undefined | null): Role | undefined {
  return value === "posting" || value === "training" ? value : undefined;
}

/** Pages that belong to one role: opening one shows that role's menu. */
export function roleForPath(path: string): Role | null {
  if (path === "/agent" || path.startsWith("/agent/")) return "training";
  if (["/create", "/mine", "/payments"].includes(path) || path === "/fixes" || path.startsWith("/fixes/")) return "posting";
  return null;
}
