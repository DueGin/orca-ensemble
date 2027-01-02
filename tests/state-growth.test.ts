// What stays in the plugin's index, which is rewritten whole on every change: launches of chats, sessions long ended,
// and a file that can't be read.
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRun } from "../src/shared/collab";
import { checkTeam, type Team } from "../src/shared/team";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { readJsonOrSetAside, writeAtomic } from "../src/worker/files";
import { adoptEarlierState } from "../src/worker/migrate";
import { Store, type LeadSession, type PlannerJob } from "../src/worker/store";

/** How many renames and reads fail first, as on Windows while another program holds the file. */
const held = vi.hoisted(() => ({ times: 0, reads: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    readFile: async (...args: Parameters<typeof real.readFile>) => {
      if (held.reads <= 0) return real.readFile(...args);
      held.reads -= 1;
      throw Object.assign(new Error("EBUSY: resource busy or locked, open"), { code: "EBUSY" });
    },
    rename: async (from: string, to: string) => {
      if (held.times <= 0) return real.rename(from, to);
      held.times -= 1;
      throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: "EPERM" });
    },
  };
});

const worker: OrcaWorker = {
  api: { major: 1, minor: 9 },
  host: { call: async <T,>() => ({}) as T, has: () => true },
  commands: { register: () => ({ dispose() {} }) },
  events: { on: () => ({ dispose() {} }) },
  hooks: { on: () => ({ dispose() {} }) },
  panels: { handle: () => ({ dispose() {} }), post() {} },
  storage: { get: async () => null, set: async () => undefined },
  settings: { get: async () => null },
  log() {},
};

/** Orca that starts everything as asked, or everything as a chat. */
class FakeOrca extends OrcaAdapter {
  always: "chat" | null = null;
  constructor() {
    super(worker);
  }
  override async launch(input: { surface?: "chat" | "terminal" }) {
    return { terminalId: "term_lead", surface: this.always ?? input.surface ?? "terminal", note: null };
  }
  override async createWorkspace(input: { surface?: "chat" | "terminal" }) {
    return { terminalId: "term_lead", workspaceId: "w2", path: root, surface: this.always ?? input.surface ?? "terminal", note: null };
  }
  override async runCli<T>(): Promise<T> {
    return {} as T;
  }
  override async installedAgents() {
    return ["claude"];
  }
}

const team = (surface: "chat" | "terminal"): Team => {
  const checked = checkTeam({ version: 1, name: "notes", mode: "delegation", lead: { agent: "claude", surface }, roles: [{ name: "writer", agent: "claude", folders: ["notes"], instructions: "Writes notes." }] });
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  return checked.team;
};

let root: string;
let store: Store;
let fake: FakeOrca;
const indexFile = () => join(root, ".data", "index.json");
const onDisk = () => JSON.parse(readFileSync(indexFile(), "utf8")) as Record<"leads" | "members" | "launches" | "planners", Record<string, unknown>>;
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const lead = (terminalId: string, endedAt: string | null): LeadSession => ({ terminalId, workspaceId: "w", path: root, projectId: null, projectName: "proj", source: { kind: "inline" }, team: team("chat"), language: "en", mode: null, locked: null, roles: [], brief: null, agentSessionId: null, createdAt: at(0), endedAt });
const member = (terminalId: string, leadTerminalId: string) => ({ terminalId, leadTerminalId, role: "writer", agent: "claude", title: "writer", createdAt: at(0) });
const api = () => createApi({ adapter: fake, store, settings: async () => ({ language: "auto", directive: true, defaultTeam: "", plannerAgent: "", plannerModel: "", runTitleInTabs: false }), locale: () => "en", problems: () => [] });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ensemble-state-"));
  store = new Store(join(root, ".data"));
  await store.load();
  fake = new FakeOrca();
});

describe("launch records of chats, which no launch hook takes", () => {
  it("keeps none for a lead started as a chat, in a workspace or a new one", async () => {
    await api().start({ workspacePath: root, team: { kind: "inline", team: team("chat") }, request: "go" });
    expect(onDisk()).toMatchObject({ launches: {}, leads: { term_lead: { path: root } } });
    expect(Object.keys(onDisk().launches)).toEqual([]);
    await api().start({ projectPath: root, newWorkspace: { name: "new" }, team: { kind: "inline", team: team("chat") }, request: "go" });
    expect(Object.keys(onDisk().launches)).toEqual([]);
  });

  it("keeps a terminal lead's for its launch hook", async () => {
    await api().start({ workspacePath: root, team: { kind: "inline", team: team("terminal") }, request: "go" });
    expect(Object.keys(onDisk().launches)).toHaveLength(1);
  });

  it("keeps none for a planner Orca started as a chat", async () => {
    await api().planTeam({ root, goal: "a team", name: "one" });
    expect(Object.keys(onDisk().launches)).toHaveLength(1);
    fake.always = "chat";
    await api().planTeam({ root, goal: "a team", name: "two" });
    expect(Object.keys(onDisk().launches)).toHaveLength(1);
  });
});

describe("sessions that ended", () => {
  it("forgets those past the newest, with their members, and keeps one that runs or has a run", async () => {
    const run = createRun({ id: "run_1", leadAgentId: "old_with_run", workspaceId: "w", mode: "team", title: "a run", rounds: 1, language: "en", now: at(0) });
    await store.create({ ...run, status: "closed" });
    await store.updateIndex((index) => {
      for (const entry of [lead("old_with_run", at(1)), lead("old", at(2)), lead("newer", at(3)), lead("newest", at(4)), lead("running", null)]) index.leads[entry.terminalId] = entry;
      for (const entry of [member("m_old", "old"), member("m_new", "newest"), member("m_run", "old_with_run"), member("m_running", "running")]) index.members[entry.terminalId] = entry;
    });
    await store.prune(2);
    expect(Object.keys(onDisk().leads).sort()).toEqual(["newer", "newest", "old_with_run", "running"]);
    expect(Object.keys(onDisk().members).sort()).toEqual(["m_new", "m_run", "m_running"]);
    // Once its run is forgotten, the session goes too.
    await store.prune(0);
    expect(Object.keys(onDisk().leads)).toEqual(["running"]);
    expect(Object.keys(onDisk().members)).toEqual(["m_running"]);
  });

  it("forgets finished planners past the newest and keeps one still planning", async () => {
    const planner = (terminalId: string, endedAt: string | null): PlannerJob => ({ terminalId, root, file: "a.team.json", goal: "", status: endedAt ? "done" : "planning", errors: [], startedAt: at(0), endedAt });
    await store.updateIndex((index) => {
      for (const entry of [planner("p1", at(1)), planner("p2", at(2)), planner("p3", null)]) index.planners[entry.terminalId] = entry;
    });
    await store.prune(1);
    expect(Object.keys(onDisk().planners).sort()).toEqual(["p2", "p3"]);
  });

  it("writes nothing when there is nothing to forget", async () => {
    await store.setLead(lead("ended", at(1)));
    const update = vi.spyOn(store, "updateIndex");
    await store.prune();
    expect(update).not.toHaveBeenCalled();
  });
});

describe("an index that can't be read", () => {
  const broken = () => readdirSync(join(root, ".data")).filter((name) => name.startsWith("index.json.broken-"));

  it("is kept aside and reported, not overwritten by the next change", async () => {
    const reported = vi.spyOn(console, "error").mockImplementation(() => undefined);
    writeFileSync(indexFile(), '{"leads": {"lead1": ');
    const next = new Store(join(root, ".data"));
    await next.load();
    await next.setLead(lead("lead2", null));
    expect(Object.keys(onDisk().leads)).toEqual(["lead2"]);
    expect(broken()).toHaveLength(1);
    expect(readFileSync(join(root, ".data", broken()[0]!), "utf8")).toBe('{"leads": {"lead1": ');
    expect(reported).toHaveBeenCalledOnce();
    reported.mockRestore();
  });

  it("is kept aside too when an earlier version's state is taken in", async () => {
    const reported = vi.spyOn(console, "error").mockImplementation(() => undefined);
    writeFileSync(indexFile(), "\0\0\0\0");
    const earlier = new Store(join(root, "earlier"));
    await earlier.setLead(lead("lead1", null));
    await adoptEarlierState(join(root, ".data"), [join(root, "earlier")]);
    expect(Object.keys(onDisk().leads)).toEqual(["lead1"]);
    expect(broken()).toHaveLength(1);
    reported.mockRestore();
  });

  it("says nothing on a first start", async () => {
    const reported = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await new Store(join(root, "fresh")).load();
    expect(reported).not.toHaveBeenCalled();
    reported.mockRestore();
  });
});

describe("writing a state file", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const on = (value: string) => Object.defineProperty(process, "platform", { ...platform, value });
  const leftovers = () => readdirSync(root).filter((name) => name.endsWith(".tmp"));
  afterEach(() => {
    Object.defineProperty(process, "platform", platform);
    held.times = 0;
    held.reads = 0;
  });

  it("waits on Windows for a file another program holds for a moment", async () => {
    on("win32");
    held.times = 3;
    await writeAtomic(join(root, "a.json"), "new");
    expect(readFileSync(join(root, "a.json"), "utf8")).toBe("new");
    expect(leftovers()).toEqual([]);
  });

  it("is not taken for broken when it is only held while it is read", async () => {
    on("win32");
    writeFileSync(join(root, "a.json"), '{"kept":1}');
    held.reads = 2;
    expect(await readJsonOrSetAside(join(root, "a.json"))).toEqual({ kept: 1 });
    expect(readdirSync(root).filter((name) => name.includes(".broken-"))).toEqual([]);
  });

  it("fails at once elsewhere, where the same error is about rights, and leaves no temporary file", async () => {
    on("linux");
    held.times = 1;
    await expect(writeAtomic(join(root, "a.json"), "new")).rejects.toThrow("EPERM");
    expect(held.times).toBe(0);
    expect(existsSync(join(root, "a.json"))).toBe(false);
    expect(leftovers()).toEqual([]);
  });
});
