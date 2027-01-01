// `agent-team <command> --help` shows the command's help; it never runs the command with "--help" as its text.
import { execFile } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

describe("asking agent-team for a command's help", () => {
  let base: string;
  let script: string;
  let socket: string;
  let server: Server;
  let seen: { command: string; input: unknown }[] = [];

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "oe-help-")));
    script = join(base, "dist", "agent-team.cjs");
    await build({ entryPoints: [join(__dirname, "..", "src", "cli", "agent-team.ts")], bundle: true, platform: "node", format: "cjs", outfile: script, logLevel: "silent" });
    socket = process.platform === "win32" ? `\\\\.\\pipe\\${basename(base)}` : join(base, "s.sock");
    server = createServer((connection) => {
      connection.setEncoding("utf8");
      let buffer = "";
      connection.on("data", (chunk: string) => {
        buffer += chunk;
        if (!buffer.includes("\n")) return;
        const { command, input } = JSON.parse(buffer) as { command: string; input: unknown };
        seen.push({ command, input });
        connection.end('{"text":"ok","isError":false}\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(socket, resolve));
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(base, { recursive: true, force: true });
  });
  beforeEach(() => {
    seen = [];
  });

  /** Runs the command as a member's shell would, and returns what reached the plugin. */
  const run = (...args: string[]) =>
    new Promise<{ command: string; input: unknown }[]>((resolve, reject) => {
      const child = execFile(process.execPath, [script, ...args], { env: { ...process.env, AGENT_TEAM_SOCKET: socket, ORCA_TERMINAL_HANDLE: "term_1" } }, (error) => (error ? reject(error) : resolve(seen)));
      child.stdin?.end();
    });

  it.each(["--help", "-h"])("asks for the command's help with %s, and does not run it", async (flag) => {
    expect(await run("report", flag)).toEqual([{ command: "help", input: { command: "report" } }]);
  });

  it.each([["--help"], ["-h"], ["help", "--help"]])("lists the commands for %j", async (...args) => {
    expect(await run(...args)).toEqual([{ command: "help", input: {} }]);
  });

  it("still passes on text that only mentions the flag, and JSON", async () => {
    expect(await run("report", "Documented the --help output.")).toMatchObject([{ command: "report", input: { result: "Documented the --help output." } }]);
    expect(await run("report", "--help", "is documented")).toMatchObject([{}, { command: "report", input: { result: "--help is documented" } }]);
    expect(await run("report", '{"result":"--help"}')).toMatchObject([{}, {}, { command: "report", input: { result: "--help" } }]);
  });
});
