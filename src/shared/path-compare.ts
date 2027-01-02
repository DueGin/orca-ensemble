// Comparing folder paths as Orca, git and people spell them. Without Node's modules, so the panel can use it too.

const windowsPath = (path: string) => /^(?:[a-z]:[\\/]|\\\\)/i.test(path);

/**
 * Whether a folder is a path or holds it. When either is a Windows path (`C:\…`, `\\host\…`), both are compared with
 * `/`, in lower case and with or without a trailing separator: Orca and git give them with `\` or `/`, and Windows
 * ignores case. Other paths are compared exactly, as `\` and case are part of a name there.
 */
export function holdsPath(folder: string, path: string): boolean {
  if (!windowsPath(folder) && !windowsPath(path)) return path === folder || path.startsWith(`${folder}/`);
  const [base, inside] = [folder, path].map((each) => each.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, ""));
  return inside === base || inside!.startsWith(`${base}/`);
}

/** Whether two paths name the same folder, however each is spelled. */
export const samePath = (a: string, b: string): boolean => holdsPath(a, b) && holdsPath(b, a);

/** The instance a folder workspace's id ends with: several of them can share one folder (see workspaceParts). */
const INSTANCE = /::workspace:[0-9a-f-]{36}$/;

/** Whether a session belongs to the workspace Orca removed: by its folder, or by id when both are folder workspaces. */
export function inWorkspace(session: { workspaceId: string | null; path: string }, removed: { workspaceId?: string | null; path: string }): boolean {
  if (session.workspaceId && removed.workspaceId && INSTANCE.test(session.workspaceId) && INSTANCE.test(removed.workspaceId)) return session.workspaceId === removed.workspaceId;
  return samePath(session.path, removed.path);
}
