/**
 * The dashboard recipes in `skill/recipes/recipe-*.md`, read as data.
 *
 * One parser feeds every place a recipe is distributed, so none of them can
 * drift from the Markdown:
 *   - `src/mcp/recipe-prompts.ts` registers each recipe as an MCP prompt,
 *     reading the files at server start;
 *   - `src/public-surface/distribution.ts` copies each one into the Claude
 *     Code plugin as its own Agent Skill.
 *
 * The directory sits at the same place relative to this module in the source
 * repo, in the generated public repo and in the installed `~/.arc-cli/app`
 * (all three carry `src/` and `skill/recipes/` side by side).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_RECIPES_DIR = fileURLToPath(
  new URL("../../skill/recipes/", import.meta.url),
);

export interface Recipe {
  /** File name, e.g. `recipe-spending.md`. */
  file: string;
  /** Frontmatter `name`, e.g. `recipe-spending`. Also the prompt name. */
  name: string;
  /** Frontmatter `description`. */
  description: string;
  /** The first `# ` heading, e.g. "Spending Dashboard". Falls back to `name`. */
  title: string;
  /** The phrases listed under `## Trigger`, without quotes. */
  triggers: string[];
  /** Everything after the frontmatter, trimmed. */
  body: string;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

function frontmatterField(block: string, key: string): string | null {
  const line = block
    .split(/\r?\n/)
    .find((l) => l.startsWith(`${key}:`));
  if (!line) return null;
  const value = line.slice(key.length + 1).trim();
  return value.replace(/^(["'])(.*)\1$/, "$2") || null;
}

/** Parse one recipe file. Returns null when it lacks a name or description. */
export function parseRecipe(file: string, source: string): Recipe | null {
  const match = FRONTMATTER.exec(source);
  if (!match) return null;
  const name = frontmatterField(match[1], "name");
  const description = frontmatterField(match[1], "description");
  if (!name || !description) return null;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) return null;

  const body = source.slice(match[0].length).trim();
  const heading = /^# (.+)$/m.exec(body);
  const triggerLine = /^## Trigger\s*\r?\n([^\n]+)/m.exec(body);
  const triggers = triggerLine
    ? [...triggerLine[1].matchAll(/"([^"]+)"/g)].map((m) => m[1])
    : [];

  return {
    file,
    name,
    description,
    title: heading ? heading[1].trim() : name,
    triggers,
    body,
  };
}

/**
 * Every well-formed recipe in `dir`, sorted by file name. A missing directory
 * gives an empty list, and a malformed file is skipped: the MCP server must
 * start even from a partial install. `tests/recipe-prompts.test.ts` is what
 * makes a malformed recipe fail loudly.
 */
export function loadRecipes(dir: string = DEFAULT_RECIPES_DIR): Recipe[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^recipe-.*\.md$/.test(f))
    .sort()
    .map((f) => parseRecipe(f, readFileSync(join(dir, f), "utf8")))
    .filter((r): r is Recipe => r !== null);
}

/** The recipe files present in `dir`, well-formed or not. */
export function listRecipeFiles(dir: string = DEFAULT_RECIPES_DIR): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^recipe-.*\.md$/.test(f))
    .sort();
}
