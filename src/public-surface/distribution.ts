/**
 * The files that list arc in AI hosts' catalogs, generated from the operation
 * registry and the recipes so none of them is written by hand:
 *
 *   server.json                              official MCP Registry entry
 *   .claude-plugin/marketplace.json          Claude Code plugin marketplace
 *   plugins/arc/.claude-plugin/plugin.json   the arc plugin
 *   plugins/arc/skills/arc/SKILL.md          the arc skill (copy of skill/SKILL.md)
 *   plugins/arc/skills/recipe-* /SKILL.md    one Agent Skill per dashboard recipe
 *
 * `scripts/publish-public.sh` writes them into the public arc-cli repo via
 * `render-public-surface.ts --write-distribution`. Tests render them in
 * memory and check them against the registry and the recipe files.
 *
 * Republishing to the MCP Registry needs a new version: bump
 * `ARC_RELEASE_VERSION` (and package.json, which a test keeps equal).
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PUBLIC_OPERATIONS } from "./operation-registry.js";
import { DEFAULT_RECIPES_DIR, loadRecipes, type Recipe } from "./recipes.js";

/** arc's release version: the MCP server's reported version, server.json and the plugin. */
export const ARC_RELEASE_VERSION = "1.1.1";

/**
 * The MCP Registry name. Domain-verified (`arc.moi` reversed), not
 * `io.github.<user>/…`: registry names are permanent, and the domain stays
 * arc's whichever GitHub account or org the repo lives under later.
 */
export const MCP_REGISTRY_NAME = "moi.arc/arc";
export const MCP_SERVER_SCHEMA =
  "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json";

export const PUBLIC_REPO = "ashrithps/arc-cli";
export const PUBLIC_REPO_URL = `https://github.com/${PUBLIC_REPO}`;
/** GitHub's numeric id for the public repo, so a deleted-and-recreated repo can't pass as arc's. */
export const PUBLIC_REPO_ID = "1207030357";
export const INSTALL_COMMAND = `curl -fsSL https://raw.githubusercontent.com/${PUBLIC_REPO}/main/install.sh | bash`;

export const MARKETPLACE_NAME = "arc-moi";
export const PLUGIN_NAME = "arc";
export const PLUGIN_DIR = "plugins/arc";

export const SERVER_JSON_PATH = "server.json";
export const MARKETPLACE_JSON_PATH = ".claude-plugin/marketplace.json";
export const PLUGIN_JSON_PATH = `${PLUGIN_DIR}/.claude-plugin/plugin.json`;
export const PLUGIN_SKILLS_DIR = `${PLUGIN_DIR}/skills`;

function toolGroups(): string[] {
  return [...new Set(PUBLIC_OPERATIONS.map((op) => op.group))];
}

/** The one-line pitch, sized for the registry's 100-character limit. */
export function serverDescription(): string {
  return `Your arc budget in any agent: ${PUBLIC_OPERATIONS.length} tools for accounts, transactions, debts and reports`;
}

// ── MCP Registry ────────────────────────────────────────────────────────────

/**
 * arc installs with a script, not from npm, PyPI or a container registry, so
 * the entry has no `packages`: it is the registry's "custom installation"
 * shape, with `websiteUrl` pointing at the install steps. How to run it goes
 * in publisher-provided `_meta`. When arc ships an npm package or the hosted
 * mcp.arc.moi, add `packages` or `remotes` here.
 */
export function renderServerJson(recipes: Recipe[] = loadRecipes()): Record<string, unknown> {
  return {
    $schema: MCP_SERVER_SCHEMA,
    name: MCP_REGISTRY_NAME,
    title: "arc",
    description: serverDescription(),
    version: ARC_RELEASE_VERSION,
    websiteUrl: `${PUBLIC_REPO_URL}#install`,
    repository: {
      url: PUBLIC_REPO_URL,
      source: "github",
      id: PUBLIC_REPO_ID,
    },
    _meta: {
      "io.modelcontextprotocol.registry/publisher-provided": {
        install: INSTALL_COMMAND,
        run: { stdio: "arc mcp", "streamable-http": "arc mcp --http" },
        tools: PUBLIC_OPERATIONS.length,
        toolGroups: toolGroups(),
        prompts: recipes.map((r) => r.name),
      },
    },
  };
}

// ── Claude Code plugin ──────────────────────────────────────────────────────

export function pluginDescription(recipes: Recipe[] = loadRecipes()): string {
  return `Your arc budget in Claude Code: the arc skill, ${recipes.length} dashboard recipes and arc's MCP server. Needs the arc CLI (see the repo's Install).`;
}

export function renderPluginJson(recipes: Recipe[] = loadRecipes()): Record<string, unknown> {
  return {
    name: PLUGIN_NAME,
    displayName: "arc",
    version: ARC_RELEASE_VERSION,
    description: pluginDescription(recipes),
    author: { name: "arc", url: "https://arc.moi" },
    homepage: "https://arc.moi",
    repository: PUBLIC_REPO_URL,
    keywords: ["budget", "personal-finance", "actual-budget", "mcp", "dashboards"],
    // The `arc` the install script put on PATH. Every call it makes is
    // checked by Agent Controls on a paired machine, as with any client.
    mcpServers: {
      arc: { command: "arc", args: ["mcp"] },
    },
  };
}

export function renderMarketplaceJson(recipes: Recipe[] = loadRecipes()): Record<string, unknown> {
  return {
    name: MARKETPLACE_NAME,
    description: "arc's own plugins for Claude Code.",
    owner: { name: "arc", url: "https://arc.moi" },
    plugins: [
      {
        name: PLUGIN_NAME,
        source: `./${PLUGIN_DIR}`,
        description: pluginDescription(recipes),
      },
    ],
  };
}

/** A recipe as a standalone Agent Skill: same body, a description that says when to use it. */
export function renderRecipeSkill(recipe: Recipe): string {
  const when = recipe.triggers.length
    ? ` Use when the user asks for ${recipe.triggers.map((t) => `"${t}"`).join(", ")}.`
    : "";
  const description = `arc dashboard recipe: ${recipe.description}.${when}`;
  return [
    "---",
    `name: ${recipe.name}`,
    `description: ${JSON.stringify(description)}`,
    "---",
    "",
    "<!-- Generated from skill/recipes/" + recipe.file + " by arc-cli-source. Do not edit by hand. -->",
    "",
    "This recipe builds on the `arc` skill in this plugin: its data commands, its rule that amounts are integer minor units, and its dashboard design system.",
    "",
    recipe.body,
    "",
  ].join("\n");
}

/** Every generated file, keyed by path relative to the public repo root. */
export function renderDistributionFiles(options: {
  skillMarkdown: string;
  recipes?: Recipe[];
}): Map<string, string> {
  const recipes = options.recipes ?? loadRecipes();
  const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n";
  const files = new Map<string, string>();
  files.set(SERVER_JSON_PATH, json(renderServerJson(recipes)));
  files.set(MARKETPLACE_JSON_PATH, json(renderMarketplaceJson(recipes)));
  files.set(PLUGIN_JSON_PATH, json(renderPluginJson(recipes)));
  files.set(`${PLUGIN_SKILLS_DIR}/arc/SKILL.md`, options.skillMarkdown);
  for (const recipe of recipes) {
    files.set(`${PLUGIN_SKILLS_DIR}/${recipe.name}/SKILL.md`, renderRecipeSkill(recipe));
  }
  return files;
}

/**
 * Write the distribution files into the public repo. The plugin's skills
 * directory is rebuilt from scratch so a removed recipe leaves no stale skill.
 * Reads the already-generated `skill/SKILL.md`, so it runs after that exists.
 */
export function writeDistribution(publicRepo: string, recipesDir: string = DEFAULT_RECIPES_DIR): string[] {
  const skillMarkdown = readFileSync(join(publicRepo, "skill/SKILL.md"), "utf8");
  const files = renderDistributionFiles({ skillMarkdown, recipes: loadRecipes(recipesDir) });
  rmSync(join(publicRepo, PLUGIN_SKILLS_DIR), { recursive: true, force: true });
  for (const [rel, content] of files) {
    const abs = join(publicRepo, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return [...files.keys()];
}
