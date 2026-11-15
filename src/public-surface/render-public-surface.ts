/**
 * Registry-driven renderers for the Arc public README and agent skill file.
 *
 * Consumers:
 *   - `scripts/publish-public.sh` calls this module via a `--write` CLI entry
 *     to replace content between marker pairs in source and public repo files.
 *   - `tests/public-surface-render.test.ts` asserts that the generated markdown
 *     covers the entire operation registry.
 *
 * Generation is deliberately idempotent and hand-content-preserving: each
 * generated block is wrapped with BEGIN/END markers so hand-maintained
 * install / runtime / security notes can coexist unchanged.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { PUBLIC_OPERATIONS } from "./operation-registry.js";
import { writeDistribution } from "./distribution.js";
import type {
  PublicOperation,
  PublicOperationGroup,
} from "./registry-types.js";

export const README_MARKER_BEGIN = "<!-- BEGIN:ARC_OPERATIONS_README -->";
export const README_MARKER_END = "<!-- END:ARC_OPERATIONS_README -->";
export const SKILL_MARKER_BEGIN = "<!-- BEGIN:ARC_OPERATIONS_SKILL -->";
export const SKILL_MARKER_END = "<!-- END:ARC_OPERATIONS_SKILL -->";

// Canonical group order for rendering. Mirrors the order groups appear in
// `PUBLIC_OPERATIONS`; keeping the array explicit makes the output stable
// even if the registry file is reorganized later.
const GROUP_ORDER: readonly PublicOperationGroup[] = [
  "accounts",
  "transactions",
  "categories",
  "payees",
  "tags",
  "rules",
  "schedules",
  "budgets",
  "query",
  "portfolio",
  "goals",
  "debts",
  "statements",
  "splits",
  "reconcile",
  "server",
  "agent",
];

const GROUP_TITLES: Record<PublicOperationGroup, string> = {
  accounts: "Accounts",
  transactions: "Transactions",
  categories: "Categories",
  payees: "Payees",
  tags: "Tags",
  rules: "Rules",
  schedules: "Schedules",
  budgets: "Budgets",
  query: "Query",
  portfolio: "Portfolio",
  goals: "Goals",
  debts: "Debts",
  statements: "Statements",
  splits: "Group Splits",
  reconcile: "Reconcile",
  server: "Server",
  agent: "Agent",
};

const GROUP_TAGLINES: Record<PublicOperationGroup, string> = {
  accounts: "Manage on- and off-budget accounts and balances.",
  transactions:
    "Create, update, split, transfer, and batch-process transactions.",
  categories:
    "Manage category groups and individual categories, and the sinking-fund savings targets (`#template … by YYYY-MM` + `#goal`) Actual keeps in each category's note.",
  payees: "Manage payees, merge duplicates, and look up usage.",
  tags:
    "Manage Actual Budget tags (color, description) and apply / unapply them on transactions. Tag membership lives in transaction notes as `#tag`.",
  rules: "Define and maintain auto-categorization and payee-cleanup rules.",
  schedules: "Manage recurring schedules and post them as transactions.",
  budgets:
    "Inspect budget months, set budgeted amounts, and switch between budgets.",
  query: "Read-only reports and ad-hoc Actual queries.",
  portfolio:
    "Track investment holdings and trade activity (read-only). Investment data lives in account notes (`#investment:` / `#hold:v1:`) and `#act:`-tagged transactions.",
  goals:
    "Savings goals. A goal is an ordinary account whose note carries a `#goal:` tag, so goals created here appear in the arc app and vice versa. Amounts are integer minor units.",
  debts:
    "Credit cards, loans and BNPL plans as the arc app (1.0.49+) follows them: each a cycle with a due date, amount due, minimum and state (paid / part paid / unpaid / overdue), plus payoff maths and the \"Pay here first\" plan. A debt's details live in its account note as one `#debt|` line, and statement figures in an `arc-debt-cycles:<account>` note, so what you set or record here shows on the phone and vice versa. Cards in another currency are judged in their own currency.",
  statements:
    "The statements the arc app (1.0.50+) files for each account: their figures, whether each reconciled with the bank, the undo journal, the statement and due days learned from them, the payment due on a card, and the fees of the last 12 months with the late fees worth asking back. They live in an `arc-statements:<account>` note, so what the phone filed reads here. Filing a statement and statement passwords stay on the phone; from here you can switch auto-filing per account, dismiss a fee suggestion, and undo the newest filing exactly as the phone does. Amounts are minor units of the statement's currency, signed as Actual stores the balance (a card that owes is negative).",
  splits:
    "Share a transaction with other people and track what they owe you. Two kinds live in a budget: `#gsplit|` tokens in transaction notes (a virtual overlay — no money moves, and balances, registers and reconciliation are untouched), and the arc app's IOUs ledger (1.0.49+), one on-budget account whose rows are what each person owes you or you owe them (read it with `ious`).",
  reconcile:
    "Check a bank statement (CSV or JSON) against an account's transactions: what matches, what the ledger is missing, what the bank never saw, and where the amounts disagree. Uses the same matching as the arc app's statement import, so fuzzy merchant names, posting-date drift and FX estimates line up. Statement amounts are signed from the account holder's side (negative = money out).",
  server:
    "Server lifecycle. Managed Arc servers scale to zero, so one that has been idle must start before it can answer. Every other command absorbs this automatically; call `wake` when you would rather pay the wait up front.",
  agent:
    "Agent Controls. On a machine paired with the arc app, every operation is checked against the permissions you set on your phone. These two tools let an agent see those permissions and finish a call that waited for your approval. They are never gated, and no tool can approve or deny anything — that takes your Face ID or Touch ID.",
};

/**
 * What happens to an operation under the default **Standard** preset on a
 * paired machine. The phone can change any of it per agent; this is the
 * starting point a reader needs to predict an approval prompt.
 */
export function approvalLabel(op: PublicOperation): string {
  if (op.group === "agent") return "never asks";
  if (op.risk === "read") return "runs";
  if (op.risk === "destructive") return "asks · destructive";
  return "asks";
}

const APPROVAL_NOTE =
  "**Approvals.** On a machine paired with the arc app (`arc auth pair`), each operation is checked against the permissions you set on your phone. Under the default **Standard** preset, reads run and every change asks first: the agent waits while your phone shows the request, and it runs once you approve with Face ID. Each entry below is tagged with what it does under Standard. Installs set up with the app's payload command (not paired) run everything and keep a local log only.";

function groupOperations(
  ops: readonly PublicOperation[],
): Map<PublicOperationGroup, PublicOperation[]> {
  const map = new Map<PublicOperationGroup, PublicOperation[]>();
  for (const g of GROUP_ORDER) map.set(g, []);
  for (const op of ops) {
    const list = map.get(op.group);
    if (list) list.push(op);
  }
  // Stable within-group order: default ops first, advanced last, then
  // preserve registry insertion order inside each tier.
  for (const [, list] of map) {
    list.sort((a, b) => {
      if (a.defaultExposure === b.defaultExposure) return 0;
      return a.defaultExposure === "default" ? -1 : 1;
    });
  }
  return map;
}

function formatAliases(op: PublicOperation): string {
  if (!op.aliases || op.aliases.length === 0) return "";
  return ` (alias: ${op.aliases.map((a) => `\`${a}\``).join(", ")})`;
}

function advancedTag(op: PublicOperation): string {
  return op.defaultExposure === "advanced" ? " _(advanced)_" : "";
}

function firstExample(op: PublicOperation): string {
  return op.examples[0] ?? `arc ${op.group} ${op.subcommand}`;
}

// ── README renderer ─────────────────────────────────────────────────────────

export function renderPublicReadmeSections(): string {
  const grouped = groupOperations(PUBLIC_OPERATIONS);
  const lines: string[] = [];
  lines.push(
    "<!-- Generated from src/public-surface/operation-registry.ts. Do not edit by hand. -->",
  );
  lines.push("");
  lines.push(
    "Arc exposes the commands below both as CLI subcommands and as MCP tools (`arc mcp`). Every entry is generated from the single operation registry, so the CLI, MCP, and docs always match.",
  );
  lines.push("");
  lines.push(APPROVAL_NOTE);
  lines.push("");

  for (const group of GROUP_ORDER) {
    const ops = grouped.get(group) ?? [];
    if (ops.length === 0) continue;
    lines.push(`## ${GROUP_TITLES[group]}`);
    lines.push("");
    lines.push(GROUP_TAGLINES[group]);
    lines.push("");
    for (const op of ops) {
      lines.push(
        `- **\`arc ${op.group} ${op.subcommand}\`**${formatAliases(op)} — ${op.description}${advancedTag(op)} _Approval: ${approvalLabel(op)}._`,
      );
      lines.push("");
      lines.push("  ```bash");
      lines.push(`  ${firstExample(op)}`);
      lines.push("  ```");
      lines.push("");
    }
  }

  return lines.join("\n").trimEnd() + "\n";
}

// ── SKILL renderer ──────────────────────────────────────────────────────────

export function renderPublicSkillSections(): string {
  const grouped = groupOperations(PUBLIC_OPERATIONS);
  const lines: string[] = [];
  lines.push(
    "<!-- Generated from src/public-surface/operation-registry.ts. Do not edit by hand. -->",
  );
  lines.push("");
  lines.push(
    "Arc's data-operation surface is exposed identically through the CLI and through `arc mcp` (stdio MCP server). Every operation below is available as both `arc <group> <subcommand>` on the command line and as an MCP tool named `arc_<group>_<subcommand>`. Prefer the MCP tools from inside agents — argument validation and error messages are structured.",
  );
  lines.push("");
  lines.push(
    "Each entry is tagged with its mode (`read` or `write`) and exposure tier. Tools tagged `(advanced)` are batch, destructive, or global-state operations; treat them as opt-in and double-check inputs before calling.",
  );
  lines.push("");
  lines.push(APPROVAL_NOTE);
  lines.push("");
  lines.push(
    "When a call needs approval, the tool waits up to 45 seconds. If the user has not decided by then it returns `{\"status\": \"pending_approval\", \"request_id\": …}` — not an error. Tell the user it is waiting on their phone, then call `arc_agent_request_status` with that `request_id`; it runs the approved call exactly once and returns its result. A denied call returns an error: do not retry it or look for another tool that does the same thing.",
  );
  lines.push("");

  for (const group of GROUP_ORDER) {
    const ops = grouped.get(group) ?? [];
    if (ops.length === 0) continue;
    lines.push(`## ${GROUP_TITLES[group]}`);
    lines.push("");
    lines.push(GROUP_TAGLINES[group]);
    lines.push("");
    for (const op of ops) {
      const exposure =
        op.defaultExposure === "advanced" ? " (advanced)" : "";
      lines.push(
        `### \`arc ${op.group} ${op.subcommand}\`${formatAliases(op)}`,
      );
      lines.push("");
      lines.push(
        `- mode: **${op.mode}**${exposure}`,
      );
      lines.push(`- risk: **${op.risk}** · approval under Standard: **${approvalLabel(op)}**`);
      lines.push(`- mcp tool: \`${op.mcpTool}\``);
      lines.push(`- ${op.description}`);
      if (op.examples.length > 0) {
        lines.push("");
        lines.push("```bash");
        for (const ex of op.examples) lines.push(ex);
        lines.push("```");
      }
      lines.push("");
    }
  }

  lines.push("## MCP Parity");
  lines.push("");
  lines.push(
    "Running `arc mcp` starts a stdio MCP server that registers one tool per entry above. Tool names follow `arc_<group>_<subcommand>` (hyphens become underscores). The same argument names, defaults, and validation rules apply on both surfaces.",
  );

  return lines.join("\n").trimEnd() + "\n";
}

// ── Marker-replacement helpers ──────────────────────────────────────────────

export function replaceBetweenMarkers(
  source: string,
  begin: string,
  end: string,
  replacement: string,
): string {
  const beginIdx = source.indexOf(begin);
  const endIdx = source.indexOf(end);
  if (beginIdx === -1 || endIdx === -1 || endIdx < beginIdx) {
    throw new Error(
      `replaceBetweenMarkers: missing or misordered markers ('${begin}' / '${end}')`,
    );
  }
  const before = source.slice(0, beginIdx + begin.length);
  const after = source.slice(endIdx);
  return `${before}\n${replacement}\n${after}`;
}

export interface WriteTargets {
  readmePath?: string;
  skillPath?: string;
}

export function writeGeneratedSections(targets: WriteTargets): void {
  if (targets.readmePath) {
    const readme = readFileSync(targets.readmePath, "utf8");
    const nextReadme = replaceBetweenMarkers(
      readme,
      README_MARKER_BEGIN,
      README_MARKER_END,
      renderPublicReadmeSections(),
    );
    writeFileSync(targets.readmePath, nextReadme);
  }

  if (targets.skillPath) {
    const skill = readFileSync(targets.skillPath, "utf8");
    const nextSkill = replaceBetweenMarkers(
      skill,
      SKILL_MARKER_BEGIN,
      SKILL_MARKER_END,
      renderPublicSkillSections(),
    );
    writeFileSync(targets.skillPath, nextSkill);
  }
}

// ── CLI entry point ─────────────────────────────────────────────────────────

function parseFlag(argv: string[], flag: string): string | null {
  const idx = argv.indexOf(flag);
  if (idx === -1) return null;
  const value = argv[idx + 1];
  if (!value) {
    throw new Error(`${flag} requires a path to the target repo`);
  }
  return value;
}

function main(argv: string[]): void {
  const publicRepo = parseFlag(argv, "--write");
  const sourceRepo = parseFlag(argv, "--write-source");
  const distributionRepo = parseFlag(argv, "--write-distribution");

  if (distributionRepo) {
    // server.json, the plugin marketplace and the plugin. Runs after
    // skill/SKILL.md exists in that repo, because the plugin carries a copy.
    const absRepo = resolve(distributionRepo);
    const written = writeDistribution(absRepo);
    process.stdout.write(`Wrote ${written.length} distribution files in ${absRepo}\n`);
  }

  if (!publicRepo && !sourceRepo) {
    if (distributionRepo) return;
    process.stdout.write(renderPublicReadmeSections());
    process.stdout.write("\n");
    process.stdout.write(renderPublicSkillSections());
    return;
  }

  if (publicRepo) {
    const absRepo = resolve(publicRepo);
    writeGeneratedSections({
      readmePath: resolve(absRepo, "README.md"),
      skillPath: resolve(absRepo, "skill/SKILL.md"),
    });
    process.stdout.write(`Updated public generated sections in ${absRepo}\n`);
  }

  if (sourceRepo) {
    // Only skills/arc.md hosts the generated operations catalog in the source
    // repo; source README.md holds a registry-driven-surface pointer instead.
    const absRepo = resolve(sourceRepo);
    writeGeneratedSections({
      skillPath: resolve(absRepo, "skills/arc.md"),
    });
    process.stdout.write(`Updated source generated sections in ${absRepo}\n`);
  }
}

// Run only when invoked directly (e.g. `tsx src/public-surface/render-public-surface.ts --write /path`).
const invokedDirectly = (() => {
  try {
    const entry = process.argv[1];
    if (!entry) return false;
    const url = new URL(import.meta.url);
    return url.pathname.endsWith(entry) || entry.endsWith("render-public-surface.ts");
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `render-public-surface: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }
}
