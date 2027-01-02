import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inLanguage, isChinese, isPromptLanguage, languageFromLocale } from "../src/shared/modes";
import { promptsFor } from "../src/shared/prompts";
import * as ru from "../src/shared/prompt-ru";
import { checkTeam } from "../src/shared/team";
import { plannerPrompt } from "../src/shared/planner";
import { STRINGS } from "../src/ui/strings";
import { t } from "../src/ui/i18n";
import { launchNoteText, toolsFor } from "../src/worker/collab";

function leaves(tree: unknown, prefix = ""): Record<string, string> {
  if (typeof tree === "string") return { [prefix]: tree };
  return Object.assign({}, ...Object.entries(tree as Record<string, unknown>).map(([key, value]) => leaves(value, prefix ? `${prefix}.${key}` : key)));
}
const placeholders = (value: string) => [...value.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();
afterEach(() => vi.unstubAllGlobals());

describe("Russian language routing", () => {
  it.each([
    ["ru", "ru"], ["ru-RU", "ru"], ["ru_RU", "ru"], ["RU-kz", "ru"], ["ru-BY", "ru"],
    ["en-US", "en"], ["ja", "en"], ["", "en"], [null, "en"], [undefined, "en"],
  ] as const)("maps %s to %s", (locale, expected) => expect(languageFromLocale(locale)).toBe(expected));

  it("selects all four languages and preserves the English default", () => {
    for (const [lang, expected] of [["en", "English"], ["zh", "简体"], ["zh-Hant", "繁體"], ["ru", "Русский"], [null, "English"], [undefined, "English"]] as const) {
      expect(inLanguage(lang, "English", "简体", "繁體", "Русский")).toBe(expected);
      expect(isChinese(lang)).toBe(lang === "zh" || lang === "zh-Hant");
    }
    expect(promptsFor("ru")).toBe(ru);
    expect(isPromptLanguage("ru")).toBe(true);
    expect(isPromptLanguage("auto")).toBe(false);
  });

  it("keeps ru in team files and plugin manifest settings", () => {
    const base = { version: 1, name: "web", lead: { agent: "claude" }, roles: [{ name: "api", agent: "codex" }] };
    const result = checkTeam({ ...base, language: "ru" });
    expect(result.ok && result.team.language).toBe("ru");
    const manifest = JSON.parse(readFileSync(new URL("../orca-plugin.json", import.meta.url), "utf8"));
    const setting = manifest.contributes.settings.find((entry: { key: string }) => entry.key === "language");
    expect(setting.enum).toEqual(expect.arrayContaining(["auto", "zh", "en", "zh-Hant", "ru"]));
    expect(setting.enumLabels[setting.enum.indexOf("ru")]).toBe("Русский");
    expect(setting.default).toBe("auto");
  });

  it("has exactly the English UI keys and placeholders", () => {
    const en = leaves(STRINGS.en);
    const russian = leaves(STRINGS.ru);
    expect(Object.keys(russian).sort()).toEqual(Object.keys(en).sort());
    for (const [key, value] of Object.entries(en)) {
      const translated = russian[key];
      expect(translated, key).toBeTruthy();
      expect(placeholders(translated), key).toEqual(placeholders(value));
    }
  });

  it.each(["ru", "ru-RU"])("routes every UI leaf for %s", (locale) => {
    vi.stubGlobal("window", { orca: { locale } });
    for (const [key, value] of Object.entries(leaves(STRINGS.ru))) {
      expect(t(key), key).toBe(value.replace(/\{\{\w+\}\}/g, ""));
    }
  });

  it("renders planner prompt, launch notices and tool metadata in Russian", () => {
    expect(plannerPrompt("goal", "team.json", "ru", null)).toContain("Спроектируй команду агентов");
    expect(plannerPrompt("goal", "team.json", "ru", ["qwen-code"])).toContain("qwen-code (команда `qwen`)");
    expect(launchNoteText("opencode2", "model", "ru")).toContain("OpenCode по умолчанию");
    expect(launchNoteText("codex", "effort", "ru")).toContain("значение по умолчанию");
    const russian = toolsFor("ru");
    for (const kind of ["lead", "member"] as const) {
      expect(russian[kind].map((tool) => tool.name)).toEqual(toolsFor("en")[kind].map((tool) => tool.name));
      for (const tool of russian[kind]) {
        expect(tool.title).toMatch(/[А-Яа-яЁё]/);
        expect(tool.description).toMatch(/[А-Яа-яЁё]/);
      }
    }
  });
});
