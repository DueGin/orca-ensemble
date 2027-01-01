// The plugin's state files: written whole or not at all, and never lost to a file that can't be read.
import { readFile, rename, unlink, writeFile } from "node:fs/promises";

const RETRIES = 6;
let writes = 0;

/** On Windows a virus scanner, a backup or a reader holding a file for a moment makes a rename onto it fail. */
const isHeld = (error: unknown) => ["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException)?.code ?? "");

/** Renames over `to`; a file something else holds is tried again for about a second and a half. */
async function renameOver(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (process.platform !== "win32" || !isHeld(error) || attempt >= RETRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
    }
  }
}

/** Writes a file whole: readers see the old text or the new one, never a part. */
export async function writeAtomic(file: string, text: string): Promise<void> {
  const temp = `${file}.${process.pid}.${Date.now()}.${(writes += 1)}.tmp`;
  try {
    await writeFile(temp, text);
    await renameOver(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

/**
 * The JSON object in a file, or null when there is no file. One that can't be read as JSON is moved aside (to
 * `<file>.broken-<time>`) and reported: the next change writes the file anew, and would end what could be rescued.
 */
export async function readJsonOrSetAside<T extends object>(file: string): Promise<T | null> {
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) return value as T;
    throw new Error("not a JSON object");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    const aside = `${file}.broken-${Date.now()}`;
    await renameOver(file, aside);
    console.error(`[ensemble] ${file} could not be read (${error instanceof Error ? error.message : String(error)}); starting without it, and keeping it as ${aside}`);
    return null;
  }
}
