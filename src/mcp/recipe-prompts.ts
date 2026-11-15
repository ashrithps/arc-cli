/**
 * arc's dashboard recipes as MCP prompts.
 *
 * Every `skill/recipes/recipe-*.md` becomes one prompt with the recipe's own
 * name and description. The files are read when the server starts, so a new
 * or edited recipe needs no code change, and there is no second copy to drift.
 *
 * A recipe is written for an agent with a shell (`arc query … --json`). Over
 * MCP the same data comes from the `arc_<group>_<subcommand>` tools, so the
 * prompt opens with that mapping before the recipe itself.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { loadRecipes, type Recipe } from '../public-surface/recipes.js';

export const RECIPE_PROMPT_PREAMBLE = `Build this arc dashboard as one self-contained HTML file, from the user's real budget data.

Get the data with the arc MCP tools. Each \`arc <group> <subcommand> --flag value\` command below is the tool \`arc_<group>_<subcommand>\` (hyphens become underscores) with the flags as arguments: \`arc query monthly --months 6\` is \`arc_query_monthly\` with \`{"months": 6}\`. If you have a shell with the \`arc\` CLI instead, run the commands as written.

Amounts come back as integer minor units: divide by 100 before showing them, and show no currency symbol unless the user has said which currency they use. Use arc's dark editorial look (near-black background, DM Serif Display, Outfit and JetBrains Mono, the arc nav bar linking to https://arc.moi). Call it "arc", never "Actual Budget".`;

export function renderRecipePrompt(recipe: Recipe, request?: string): string {
  const parts = [RECIPE_PROMPT_PREAMBLE, '---', recipe.body];
  const ask = request?.trim();
  if (ask) parts.push('---', `The user also asked for: ${ask}`);
  return parts.join('\n\n');
}

/** Register one prompt per recipe. Returns the names registered. */
export function registerRecipePrompts(
  server: McpServer,
  recipes: Recipe[] = loadRecipes()
): string[] {
  const names: string[] = [];
  for (const recipe of recipes) {
    server.registerPrompt(
      recipe.name,
      {
        title: recipe.title,
        description: recipe.description,
        argsSchema: {
          request: z
            .string()
            .optional()
            .describe('Anything to adjust: a month, a category, an account, a date range.'),
        },
      },
      ({ request }) => ({
        description: recipe.description,
        messages: [
          {
            role: 'user' as const,
            content: { type: 'text' as const, text: renderRecipePrompt(recipe, request) },
          },
        ],
      })
    );
    names.push(recipe.name);
  }
  return names;
}
