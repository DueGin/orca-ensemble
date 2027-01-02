// How `orca-ensemble` and `agent-team` find the running plugin from any shell: the plugin writes where it listens
// (current.json), and the commands installed in ~/.local/bin read it, so they keep working when an update moves the
// plugin's folder.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { TEAM_BIN } from "../shared/modes";
import { currentFile } from "../shared/paths";
import { CLIENT_BIN } from "./client";

export { currentFile };

/** Records the running plugin: its socket, its `orca-ensemble` and `agent-team`, and a Node to run them with (Orca's own, as Node). */
export function writeCurrent(home: string, info: { socket: string; pluginRoot: string; node: string; pid: number }): void {
  const file = currentFile(home);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${info.pid}.tmp`;
  const record = { socket: info.socket, bin: join(info.pluginRoot, "bin", CLIENT_BIN), team: join(info.pluginRoot, "bin", TEAM_BIN), node: info.node, pluginRoot: info.pluginRoot, pid: info.pid, startedAt: new Date().toISOString() };
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
}

/** Removes the record when this process wrote it (a newer plugin's stays). */
export function removeCurrent(home: string, pid: number): void {
  try {
    const file = currentFile(home);
    if ((JSON.parse(readFileSync(file, "utf8")) as { pid?: number }).pid === pid) unlinkSync(file);
  } catch {
    // Not ours, or gone.
  }
}

/** The script installed as ~/.local/bin/orca-ensemble. */
export const CLIENT_SCRIPT = [
  "#!/bin/sh",
  "# Installed by the Ensemble plugin for Orca: runs the orca-ensemble command of the plugin Orca is running now.",
  'info="$HOME/.orca-ensemble/current.json"',
  'field() { sed -n "s/.*\\"$1\\": *\\"\\([^\\"]*\\)\\".*/\\1/p" "$info" 2>/dev/null | head -n 1; }',
  "bin=$(field bin)",
  'if [ -z "$bin" ] || [ ! -x "$bin" ]; then',
  '  echo "orca-ensemble: Orca with the Ensemble plugin is not running (open Orca and enable the plugin)." >&2',
  "  exit 2",
  "fi",
  'ORCA_ENSEMBLE_SOCKET="${ORCA_ENSEMBLE_SOCKET:-$(field socket)}" AGENT_TEAM_NODE="${AGENT_TEAM_NODE:-$(field node)}" exec "$bin" "$@"',
  "",
].join("\n");

/** The second line of every script this plugin installs: it says whose file it is, so a later run may replace it. */
const SHIM_MARKER = "# Installed by the Ensemble plugin";
const CMD_MARKER = "rem Installed by the Ensemble plugin";

/** `value` as one POSIX shell word, so a home or plugin folder with a space still works. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** The script installed as ~/.local/bin/agent-team. A chat has no PATH from the launch hook, so its first message names
 * this stable path; the script runs the plugin's own `agent-team` (see `team` in current.json) whichever version runs.
 * `fallback` is this plugin's own agent-team, baked in: a reload or update removes current.json for a moment, and the
 * script should still reach a plugin then (the original CLI retries while no plugin answers). */
function teamScript(fallback: string): string {
  return [
    "#!/bin/sh",
    `${SHIM_MARKER} for Orca: runs the agent-team command of the plugin Orca is running now.`,
    'info="$HOME/.orca-ensemble/current.json"',
    'field() { sed -n "s/.*\\"$1\\": *\\"\\([^\\"]*\\)\\".*/\\1/p" "$info" 2>/dev/null | head -n 1; }',
    `fallback=${shellQuote(fallback)}`,
    "team=$(field team)",
    "bin=$(field bin)",
    'if [ -z "$team" ] && [ -n "$bin" ]; then team="$(dirname "$bin")/agent-team"; fi',
    'if [ -z "$team" ] || [ ! -x "$team" ]; then team="$fallback"; fi',
    'if [ -z "$team" ] || [ ! -x "$team" ]; then',
    '  echo "agent-team: Orca with the Ensemble plugin is not running (open Orca and enable the plugin)." >&2',
    "  exit 2",
    "fi",
    'AGENT_TEAM_SOCKET="${AGENT_TEAM_SOCKET:-$(field socket)}" AGENT_TEAM_NODE="${AGENT_TEAM_NODE:-$(field node)}" exec "$team" "$@"',
    "",
  ].join("\n");
}

/** Writes ~/.local/bin/orca-ensemble; returns its path. */
export function installClientCommand(home: string): string {
  const dir = join(home, ".local", "bin");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, CLIENT_BIN);
  writeFileSync(path, CLIENT_SCRIPT, { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
}

/** Whether this plugin may write `path`: nothing there yet, or our own regular file (never through a symlink). */
function mayWriteShim(path: string): boolean {
  let stat: Stats;
  try {
    stat = lstatSync(path);
  } catch {
    return true;
  }
  if (!stat.isFile()) return false;
  try {
    const second = readFileSync(path, "utf8").split("\n")[1] ?? "";
    return second.startsWith(SHIM_MARKER) || second.startsWith(CMD_MARKER);
  } catch {
    return false;
  }
}

/** Writes ~/.local/bin/agent-team; returns its path, or null when something else is already there and is left alone.
 * On Windows it is the command for Git Bash; PowerShell and cmd run the one beside it (see installCmdCommand).
 * `fallback` is the plugin's own agent-team. */
export function installAgentTeamCommand(home: string, fallback = ""): string | null {
  const dir = join(home, ".local", "bin");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, TEAM_BIN);
  if (!mayWriteShim(path)) return null;
  writeFileSync(path, teamScript(fallback), { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
}

/** `path` as a batch file can name it in any code page: under the user's folder by `%USERPROFILE%`; null when what is
 * left isn't ASCII, which cmd would read in the console's code page. */
function batchPath(path: string, home: string): string | null {
  const own = path.toLowerCase().startsWith(`${home.toLowerCase()}\\`);
  const rest = (own ? path.slice(home.length) : path).replace(/%/g, "%%");
  return /^[\x20-\x7e]*$/.test(rest) ? `${own ? "%USERPROFILE%" : ""}${rest}` : null;
}

/**
 * Writes ~/.local/bin/<command>.cmd, which runs the plugin's command from PowerShell and cmd; returns its path, or null
 * when something else is there or the plugin's path can't be written in a batch file. It is bin\<command>.cmd with this
 * plugin's folder in it rather than a script that starts that one: a second batch file would read the arguments again,
 * and take `^` and quotes out of them. `node` runs it where there is no Node on the PATH. The plugin writes it again
 * when it starts, so it follows an update.
 */
export function installCmdCommand(home: string, pluginRoot: string, command: string, node: string): string | null {
  const dir = join(home, ".local", "bin");
  const path = join(dir, `${command}.cmd`);
  const user = win32.normalize(home);
  const root = batchPath(win32.normalize(pluginRoot), user);
  const runtime = batchPath(win32.normalize(node), user);
  if (root === null || !mayWriteShim(path)) return null;
  const text = readFileSync(join(pluginRoot, "bin", `${command}.cmd`), "utf8")
    .replace("@echo off\r\n", () => `@echo off\r\n${CMD_MARKER} for Orca, which writes it again when it starts.\r\n`)
    .replace("setlocal\r\n", () => `setlocal\r\n${runtime === null ? "" : `if not defined AGENT_TEAM_NODE set "AGENT_TEAM_NODE=${runtime}"\r\n`}`)
    .replace("%~dp0..", () => root);
  mkdirSync(dir, { recursive: true });
  // cmd reads a batch file while it runs it: one that is the same is left alone.
  if (!existsSync(path) || readFileSync(path, "utf8") !== text) writeFileSync(path, text);
  return path;
}

/** Writes the .cmd of `orca-ensemble` again when the user installed it, so it follows the plugin to this version. */
export function refreshClientCmd(home: string, pluginRoot: string, node: string): void {
  if (existsSync(join(home, ".local", "bin", `${CLIENT_BIN}.cmd`))) installCmdCommand(home, pluginRoot, CLIENT_BIN, node);
}
