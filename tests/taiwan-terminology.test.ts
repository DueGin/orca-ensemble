import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { STRINGS } from "../src/ui/strings";
import { outdatedTaiwanTerms } from "./taiwan-terms";

function literalText(node: ts.Node): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.flatMap((span) => [...literalText(span.expression), span.literal.text])];
  const result: string[] = [];
  ts.forEachChild(node, (child) => { result.push(...literalText(child)); });
  return result;
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sources(path) : path.endsWith(".ts") ? [path] : [];
  });
}

const root = fileURLToPath(new URL("../src/", import.meta.url));
const files = [...sources(join(root, "shared")), ...sources(join(root, "worker"))];

describe("Taiwan terminology", () => {
  it("uses the agreed terms throughout the Traditional Chinese UI tree", () => {
    expect(JSON.stringify(STRINGS["zh-Hant"])).not.toMatch(outdatedTaiwanTerms);
  });

  it("distinguishes presets from defaults in the Traditional Chinese UI", () => {
    let presetLabels = 0;
    let defaultLabels = 0;
    const check = (english: unknown, traditional: unknown, path = "") => {
      if (typeof english === "string" && typeof traditional === "string") {
        if (/preset/i.test(`${path} ${english}`)) {
          expect(traditional, path).not.toMatch(/預設(?!組態)/);
          if (traditional.includes("預設組態")) presetLabels++;
        } else if (/default/i.test(english) && traditional.includes("預設")) {
          expect(traditional, path).not.toContain("預設組態");
          defaultLabels++;
        }
      } else if (english && typeof english === "object" && traditional && typeof traditional === "object") {
        for (const [key, value] of Object.entries(english)) check(value, (traditional as Record<string, unknown>)[key], `${path}.${key}`);
      }
    };
    check(STRINGS.en, STRINGS["zh-Hant"]);
    expect(presetLabels).toBeGreaterThan(0);
    expect(defaultLabels).toBeGreaterThan(0);
  });

  it.each(files)("uses the agreed terms in Traditional Chinese literals in %s", (file) => {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const texts: string[] = [];
    if (file.endsWith("prompt-zh-hant.ts")) texts.push(...literalText(source));
    else {
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
          const index = ["inLanguage", "say"].includes(node.expression.text) ? 3 : node.expression.text === "tr" ? 2 : -1;
          if (index >= 0 && node.arguments[index]) texts.push(...literalText(node.arguments[index]));
        }
        if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name) && node.name.text === "zh-Hant") texts.push(...literalText(node.initializer));
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    for (const text of texts) expect(text).not.toMatch(outdatedTaiwanTerms);
  });

  it("retains 通過 when a plan must pass review", () => {
    expect(readFileSync(join(root, "shared/collab.ts"), "utf8")).toContain("通過計畫審核");
  });
});
