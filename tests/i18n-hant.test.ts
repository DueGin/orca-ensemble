import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inLanguage, isChinese, isPromptLanguage, languageFromLocale } from "../src/shared/modes";
import { promptsFor } from "../src/shared/prompts";
import * as hant from "../src/shared/prompt-zh-hant";
import { checkTeam } from "../src/shared/team";
import { STRINGS } from "../src/ui/strings";
import { t } from "../src/ui/i18n";
import { launchNoteText, toolsFor } from "../src/worker/collab";

function leaves(tree: unknown, prefix = ""): Record<string, string> {
  if (typeof tree === "string") return { [prefix]: tree };
  return Object.assign({}, ...Object.entries(tree as Record<string, unknown>).map(([key, value]) => leaves(value, prefix ? `${prefix}.${key}` : key)));
}
const placeholders = (value: string) => [...value.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();
afterEach(() => vi.unstubAllGlobals());

describe("Traditional Chinese language routing", () => {
  it.each([
    ["zh-TW", "zh-Hant"], ["zh-HK", "zh-Hant"], ["zh-MO", "zh-Hant"], ["zh-Hant", "zh-Hant"],
    ["zh-Hant-TW", "zh-Hant"], ["ZH_hAnT_HK", "zh-Hant"], ["zh_TW", "zh-Hant"],
    ["zh-CN", "zh"], ["zh-Hans-TW", "zh"], ["zh-SG", "zh"], ["zh", "zh"],
    ["en-US", "en"], ["ja", "en"], ["", "en"], [null, "en"], [undefined, "en"],
  ] as const)("maps %s to %s", (locale, expected) => expect(languageFromLocale(locale)).toBe(expected));

  it("selects all three languages and preserves the English default", () => {
    for (const [lang, expected] of [["en", "English"], ["zh", "简体"], ["zh-Hant", "繁體"], [null, "English"], [undefined, "English"]] as const) {
      expect(inLanguage(lang, "English", "简体", "繁體", "Русский")).toBe(expected);
      expect(isChinese(lang)).toBe(lang === "zh" || lang === "zh-Hant");
    }
    expect(promptsFor("zh-Hant")).toBe(hant);
    expect(isPromptLanguage("zh-Hant")).toBe(true);
    expect(isPromptLanguage("auto")).toBe(false);
  });

  it("keeps all supported team languages and rejects unknown values", () => {
    const base = { version: 1, name: "web", lead: { agent: "claude" }, roles: [{ name: "api", agent: "codex" }] };
    for (const language of ["en", "zh", "zh-Hant"]) {
      const result = checkTeam({ ...base, language });
      expect(result.ok && result.team.language).toBe(language);
    }
    expect(checkTeam({ ...base, language: "fr" }).ok).toBe(false);
    const manifest = JSON.parse(readFileSync(new URL("../orca-plugin.json", import.meta.url), "utf8"));
    const setting = manifest.contributes.settings.find((entry: { key: string }) => entry.key === "language");
    expect(setting.enum).toEqual(expect.arrayContaining(["auto", "zh", "en", "zh-Hant"]));
    expect(setting.enumLabels[setting.enum.indexOf("zh-Hant")]).toBe("繁體中文（台灣）");
    expect(setting.default).toBe("auto");
  });

  it("has exactly the English UI keys and placeholders", () => {
    const en = leaves(STRINGS.en);
    const traditional = leaves(STRINGS["zh-Hant"]);
    expect(Object.keys(traditional).sort()).toEqual(Object.keys(en).sort());
    for (const [key, value] of Object.entries(en)) {
      const translated = traditional[key];
      expect(translated, key).toBeTruthy();
      expect(placeholders(translated), key).toEqual(placeholders(value));
    }
  });

  it.each(["zh-TW", "zh-HK", "zh-MO", "zh-Hant-TW", "zh-CN", "en-US"])("routes every UI leaf for %s", (locale) => {
    vi.stubGlobal("window", { orca: { locale } });
    for (const [key, value] of Object.entries(leaves(STRINGS[languageFromLocale(locale)]))) {
      expect(t(key), key).toBe(value.replace(/\{\{\w+\}\}/g, ""));
    }
  });

  it("renders worker launch notices and tool metadata in Traditional Chinese", () => {
    expect(launchNoteText("opencode2", "model", "zh-Hant")).toContain("內建的預設模型");
    expect(launchNoteText("codex", "effort", "zh-Hant")).toContain("預設強度");
    const traditional = toolsFor("zh-Hant");
    for (const kind of ["lead", "member"] as const) {
      expect(traditional[kind].map((tool) => tool.name)).toEqual(toolsFor("en")[kind].map((tool) => tool.name));
      for (const tool of traditional[kind]) {
        expect(tool.title).toMatch(/[一-鿿]/);
        expect(tool.description).toMatch(/[一-鿿]/);
        expect(tool.description).not.toBe(toolsFor("zh")[kind].find((entry) => entry.name === tool.name)?.description);
      }
    }
  });
});
