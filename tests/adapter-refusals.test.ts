// Two Orca refusals the adapter must absorb: a launch refused for its effort is retried without the effort (the model
// stays), and mail to a chat that belongs to an Orca bot is resent as a question, with unknown failures logged. Also the
// terminal that mail is sent from, and what is logged of a member terminal found gone.
import { afterEach, describe, expect, it, vi } from "vitest";
import { asCaller } from "../src/worker/caller";
import { OrcaAdapter, launchRefusal, type OrcaWorker } from "../src/worker/adapter";
import { workedFor } from "../src/worker/collab";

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

const effortRefusal = "Agent opencode model aihub-glm/glm-5.4 does not support effort xhigh.";
const zcodeRefusal = "Agent zcode does not support launch-time model selection. Omit --model to run the model from its own config.";
const botRefusal = "A bot takes --type question (it answers you), --type handoff (it takes over the job) or --type status (information with no job), so send it again as one of those.";

afterEach(() => vi.restoreAllMocks());

describe("a launch refused for its effort", () => {
  function launchOrca(refuse: (args: string[]) => string | null) {
    const adapter = new OrcaAdapter(worker);
    const calls: string[][] = [];
    vi.spyOn(adapter, "runCli").mockImplementation((async (args: string[]) => {
      calls.push(args);
      const message = refuse(args);
      if (message) throw new Error(message);
      return { outcome: { kind: "terminal", handle: "term_1" } };
    }) as never);
    return { adapter, calls };
  }

  it("knows the refusal", () => {
    expect(launchRefusal(effortRefusal)).toBe("effort");
  });

  it("retries without the effort, keeps the model and says so", async () => {
    const { adapter, calls } = launchOrca((args) => (args.includes("--effort") ? effortRefusal : null));
    const started = await adapter.launch({ path: "/repo", agent: "opencode", model: "aihub-glm/glm-5.4", effort: "xhigh", prompt: "the task" });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain("--model");
    expect(calls[1]).not.toContain("--effort");
    expect(started.note).toBe("effort");
  });

  it("still drops the model when the retry is refused for it", async () => {
    const { adapter, calls } = launchOrca((args) => (args.includes("--effort") ? effortRefusal : args.includes("--model") ? zcodeRefusal : null));
    const started = await adapter.launch({ path: "/repo", agent: "opencode", model: "m", effort: "xhigh", prompt: "the task" });
    expect(calls).toHaveLength(3);
    expect(calls[2]).not.toContain("--model");
    expect(started.note).toBe("model");
  });
});

describe("a launch refused for its model outside a chat", () => {
  const dshRefusal = "Agent dsh only supports --model and --effort in chat mode.";
  it("retries as a chat without the effort when the chat refuses the effort, and keeps the model", async () => {
    const adapter = new OrcaAdapter(worker);
    const calls: string[][] = [];
    vi.spyOn(adapter, "runCli").mockImplementation((async (args: string[]) => {
      calls.push(args);
      if (args.includes("terminal") || !args.includes("chat")) throw new Error(dshRefusal);
      if (args.includes("--effort")) throw new Error(effortRefusal);
      return { outcome: { kind: "structured", handle: "structured-agent-session-s1" } };
    }) as never);
    const started = await adapter.launch({ path: "/repo", agent: "dsh", model: "m", effort: "high", prompt: "the task", chatPrompt: "chat task" });
    expect(calls).toHaveLength(3);
    expect(calls[2]).toContain("chat");
    expect(calls[2]).toContain("--model");
    expect(calls[2]).not.toContain("--effort");
    expect(started.surface).toBe("chat");
    expect(started.note).toBe("chat");
  });
});

describe("mail to a chat that belongs to a bot", () => {
  function mailOrca(fail: (args: string[]) => (Error & { code?: string }) | null) {
    const adapter = new OrcaAdapter(worker);
    const sends: string[][] = [];
    vi.spyOn(adapter, "runCli").mockImplementation((async (args: string[]) => {
      sends.push(args);
      const error = fail(args);
      if (error) throw error;
      return { ok: true };
    }) as never);
    const mail = adapter.mail.bind(adapter);
    adapter.mail = (handle, text) => asCaller({ handle: "structured-agent-session-origin", exec: adapter.runCli.bind(adapter) }, () => mail(handle, text));
    return { adapter, sends };
  }
  const refusal = (message: string, code: string) => Object.assign(new Error(message), { code });

  it("resends once as a question when the bot refuses an untyped message", async () => {
    const { adapter, sends } = mailOrca((args) => (args.includes("--type") ? null : refusal(botRefusal, "runtime_error")));
    expect(await adapter.mail("chat:session-1", "[x] hello")).toBe(true);
    expect(sends).toHaveLength(2);
    expect(sends[0]).not.toContain("--type");
    expect(sends[1]!.slice(-2)).toEqual(["--type", "question"]);
  });

  it("logs a failure with a code it does not handle", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { adapter } = mailOrca(() => refusal("boom", "runtime_error"));
    expect(await adapter.mail("chat:session-1", "hello")).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]![0])).toMatch(/^\[ensemble\].*runtime_error.*boom/);
  });

  it("keeps the gone-chat handling and does not log it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { adapter } = mailOrca(() => refusal("no such session", "session_not_found"));
    expect(await adapter.mail("chat:session-1", "hello")).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });
});

describe("background notices", () => {
  it("queues a labelled notice without opening a terminal", async () => {
    const adapter = new OrcaAdapter(worker);
    const cli = vi.spyOn(adapter, "runCli").mockResolvedValue({ status: "accepted" });
    expect(await adapter.mail("structured-agent-session-1", "hello")).toBe(true);
    expect(cli.mock.calls.map(([args]) => args)).toEqual([["agent", "send", "orca_session_id:1", "[Ensemble notice]\nhello"]]);
  });
});

describe("a member terminal found gone", () => {
  const shown = (terminal: unknown) => {
    const adapter = new OrcaAdapter(worker);
    vi.spyOn(adapter, "runCli").mockResolvedValue({ terminal } as never);
    return adapter;
  };

  it("keeps what Orca said of it, for the plugin's log", async () => {
    const closed = shown({ orphaned: true, connected: false, exitCause: { kind: "operator_close" } });
    expect(await closed.terminalAlive("term_a")).toBe(false);
    expect(closed.goneReason("term_a")).toBe("terminal show: exit cause operator_close");

    const orphaned = shown({ orphaned: true, connected: false });
    expect(await orphaned.terminalAlive("term_b")).toBe(false);
    expect(orphaned.goneReason("term_b")).toBe("terminal show: orphaned true, connected false");

    const missing = new OrcaAdapter(worker);
    vi.spyOn(missing, "runCli").mockRejectedValue(Object.assign(new Error("Terminal not found"), { code: "terminal_not_found" }));
    expect(await missing.terminalAlive("term_c")).toBe(false);
    expect(missing.goneReason("term_c")).toBe("terminal show: terminal_not_found: Terminal not found");
  });

  it.each([
    ["runtime_unavailable", "The process that last served this profile has exited"],
    [undefined, "The orca CLI was not found"],
    ["terminal_handle_stale", "The handle does not belong to this runtime"],
    ["unknown_command", "Unknown command"],
  ])("does not infer that an agent is gone from %s", async (code, message) => {
    const adapter = new OrcaAdapter(worker);
    vi.spyOn(adapter, "runCli").mockRejectedValue(Object.assign(new Error(message), { code }));
    expect(await adapter.terminalAlive("term_live")).toBe(true);
    expect(adapter.goneReason("term_live")).toBeNull();
  });

  it("has no reason while it runs", async () => {
    const live = shown({ orphaned: false, connected: true });
    expect(await live.terminalAlive("term_d")).toBe(true);
    expect(live.goneReason("term_d")).toBeNull();
  });

  it("says how long the member had worked", () => {
    const at = Date.parse("2026-12-13T10:00:00Z");
    expect(workedFor("2026-12-13T09:59:18Z", at)).toBe("42 s");
    expect(workedFor("2026-12-13T09:50:12Z", at)).toBe("9.8 min");
    expect(workedFor("not a date", at)).toBe("an unknown time");
  });

  it("says how long it has been silent only when Orca saw it print, counting what the plugin typed into it (#37)", async () => {
    const silent = shown({ connected: true, lastOutputAt: Date.now() - 90_000 });
    expect(await silent.quietFor("term_e")).toBeGreaterThanOrEqual(90_000);
    silent.noteWorking("term_e");
    expect(await silent.quietFor("term_e")).toBeLessThan(1_000);
    // No output since Orca attached the terminal, an Orca that doesn't say, a lost connection, a chat: unknown.
    expect(await shown({ connected: true, lastOutputAt: null }).quietFor("term_f")).toBeNull();
    expect(await shown({ connected: true }).quietFor("term_f")).toBeNull();
    expect(await shown({ connected: false, lastOutputAt: Date.now() - 90_000 }).quietFor("term_f")).toBeNull();
    expect(await shown({ connected: true, lastOutputAt: Date.now() - 90_000 }).quietFor("structured-agent-session-1")).toBeNull();
  });
});
