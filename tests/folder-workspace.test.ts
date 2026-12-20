// #49: two Orca workspaces can share one folder — the project's main workspace (<repoId>::<path>) and a folder
// workspace (<repoId>::<path>::workspace:<uuid>). Launches, agent listings and the mail sender terminal must name the
// lead's own workspace by id, not by path, and the hook must strip the folder workspace suffix from the path.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { onAgentLaunch, type HookDeps } from "../src/worker/hooks";
import { Store } from "../src/worker/store";
import { workspaceParts } from "../src/shared/paths";
import { checkTeam } from "../src/shared/team";

const worker: OrcaWorker = {
  api: { major: 1, minor: 14 },
  host: { call: async <T,>() => ({}) as T, has: () => true },
  commands: { register: () => ({ dispose() {} }) },
  events: { on: () => ({ dispose() {} }) },
  hooks: { on: () => ({ dispose() {} }) },
  panels: { handle: () => ({ dispose() {} }), post() {} },
  storage: { get: async () => null, set: async () => undefined },
  settings: { get: async () => null },
  log() {},
};

const FOLDER_SUFFIX = "::workspace:123e4567-e89b-12d3-a456-426614174000";
const folderId = (path: string) => `repo::${path}${FOLDER_SUFFIX}`;

const team = checkTeam({ version: 1, name: "web", mode: "auto", lead: { agent: "claude" }, roles: [{ name: "writer", agent: "claude", folders: ["notes"], instructions: "Writes notes." }] });
if (!team.ok) throw new Error(team.errors.join("\n"));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "oat-folder-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("folder workspace ids", () => {
  it("strips the workspace instance suffix from the path", () => {
    expect(workspaceParts(folderId(root))).toEqual({ projectId: "repo", path: root });
    expect(workspaceParts(`repo::${root}`)).toEqual({ projectId: "repo", path: root });
    expect(workspaceParts("folder:abc")).toEqual({ projectId: null, path: null });
    expect(workspaceParts(null)).toEqual({ projectId: null, path: null });
  });

  it("finds the folder workspace's team file in the launch hook", async () => {
    mkdirSync(join(root, ".agents", "teams"), { recursive: true });
    writeFileSync(join(root, ".agents", "teams", "web.team.json"), JSON.stringify(team.team));
    const store = new Store(join(root, ".data"));
    await store.load();
    const deps: HookDeps = { orca: worker, store, pluginRoot: "/plugins/agent-team", socket: "/tmp/s.sock", nodeBin: "/bin/node", settings: async () => ({ directive: true, defaultTeam: "", language: "auto" }), locale: () => "en" };
    const event = await onAgentLaunch(deps, { agent: "claude", workspaceId: folderId(root), terminalId: "t1", command: "claude '@team web\nDo it'", env: {} });
    expect(store.lead("t1")?.source).toEqual({ kind: "file", file: ".agents/teams/web.team.json" });
    expect(store.lead("t1")?.path).toBe(root);
    expect(event.command).toContain("You are the lead of the agent team");
  });
});

describe("workspace selectors", () => {
  function launchOrca() {
    const adapter = new OrcaAdapter(worker);
    adapter.prepareLaunch = async () => undefined;
    const calls: string[][] = [];
    vi.spyOn(adapter, "runCli").mockImplementation((async (args: string[]) => {
      calls.push(args);
      return { outcome: { kind: "terminal", handle: "term_1" } };
    }) as never);
    return { adapter, calls };
  }
  const selectorOf = (args: string[]) => args.slice(args.indexOf("--worktree"), args.indexOf("--worktree") + 2);

  it("launches by workspace id when it is known, and by path otherwise", async () => {
    const { adapter, calls } = launchOrca();
    const id = folderId(root);
    await adapter.launch({ path: root, workspaceId: id, agent: "claude", prompt: "the task" });
    await adapter.launch({ path: root, agent: "claude", prompt: "the task" });
    expect(selectorOf(calls[0]!)).toEqual(["--worktree", `id:${id}`]);
    expect(selectorOf(calls[1]!)).toEqual(["--worktree", `path:${root}`]);
  });

  it("lists a workspace's chats by workspace id when it is known", async () => {
    const adapter = new OrcaAdapter(worker);
    const calls: string[][] = [];
    vi.spyOn(adapter, "runCli").mockImplementation((async (args: string[]) => {
      calls.push(args);
      if (args[0] === "agent" && args[1] === "list") return { agents: [] };
      return {};
    }) as never);
    const id = folderId(root);
    await adapter.probeState("structured-agent-session-old1", root, id);
    const list = calls.find((args) => args[0] === "agent" && args[1] === "list")!;
    expect(selectorOf(list)).toEqual(["--worktree", `id:${id}`]);
  });

  it("creates the sender terminal in the lead's own workspace by id", async () => {
    const adapter = new OrcaAdapter(worker);
    const id = folderId(root);
    adapter.chatHome = () => root;
    adapter.chatWorkspaceId = () => id;
    const calls: string[][] = [];
    vi.spyOn(adapter, "runCli").mockImplementation((async (args: string[]) => {
      calls.push(args);
      return args[0] === "terminal" && args[1] === "create" ? { terminal: { handle: "term_sender" } } : { ok: true };
    }) as never);
    expect(await adapter.mail("chat:session-1", "hello")).toBe(true);
    const create = calls.find((args) => args[0] === "terminal" && args[1] === "create")!;
    expect(selectorOf(create)).toEqual(["--worktree", `id:${id}`]);
  });

  it("starts a lead in the focused folder workspace by id and keeps that id on the session", async () => {
    class RecordingOrca extends OrcaAdapter {
      launched: { path: string; workspaceId?: string | null }[] = [];
      override async launch(input: { path: string; workspaceId?: string | null; agent: string; prompt: string; surface?: "chat" | "terminal" }) {
        this.launched.push({ path: input.path, workspaceId: input.workspaceId });
        return { terminalId: `term_${this.launched.length}`, surface: input.surface ?? "terminal", note: null } as never;
      }
    }
    const adapter = new RecordingOrca(worker);
    const store = new Store(join(root, ".data"));
    await store.load();
    const api = createApi({ adapter, store, settings: async () => ({ language: "auto", directive: true, defaultTeam: "" }), locale: () => "en", problems: () => [] });
    const id = folderId(root);
    const started = await api.start({ workspaceId: id, workspacePath: root, team: { kind: "inline", team: team.team }, request: "go" });
    expect(adapter.launched[0]).toEqual({ path: root, workspaceId: id });
    expect(store.lead(started.terminalId)?.workspaceId).toBe(id);
  });
});
