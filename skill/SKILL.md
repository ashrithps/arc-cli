---
name: arc
description: "Use Arc to work with Actual budgets across accounts, transactions, categories, payees, rules, schedules, budget months, and reports. Supports multi-budget switching, the TUI, and MCP tooling."
---

<!--
⚠️  GENERATED FILE — do not edit directly.

This SKILL.md is produced by scripts/publish-public.sh in arc-cli-source.
Any hand edits here will be overwritten on the next publish.

Hand content lives in the heredoc template inside publish-public.sh.
The operation catalog between BEGIN:ARC_OPERATIONS_SKILL and
END:ARC_OPERATIONS_SKILL markers is generated from the registry at
src/public-surface/operation-registry.ts.
-->

# Arc CLI

Use `arc` for all Actual Budget work. The installed command is `arc`, not `arctual`.

Arc exposes the same operations three ways:

- as `arc <group> <subcommand>` on the command line
- as stdio MCP tools via `arc mcp` (one tool per operation)
- inside the TUI via `arc ui`

Prefer the MCP tools when driving Arc from an agent — inputs are schema-validated and errors are structured.

## Destructive Action Safety

**MANDATORY: Always confirm with the user before executing any destructive or irreversible action.** Never proceed silently. This includes but is not limited to:

- **Deleting** anything: accounts, transactions, categories, payees, rules, schedules
- **Closing** accounts
- **Batch operations**: batch-update, batch-categorize, batch-add (these touch many records at once)
- **Merging** payees (irreversible)
- **Transferring and deleting** categories (moves all transactions, then removes the category)
- **Completing** schedules (stops future occurrences permanently)
- **Switching budgets** (mutates global credential-store state)

Before running any of these, clearly state what will happen (e.g. "This will delete 3 transactions" or "This will merge payees AMZN and Amazon.com into Amazon") and ask the user to confirm. A simple "Should I proceed?" is sufficient. Do NOT skip this step even if the user's original message implies intent — always get explicit confirmation for the specific action.

Read-only operations (`arc query …`, `arc accounts list`, `arc transactions list`, etc.) do not require confirmation.

## Approvals (Agent Controls)

On a machine paired with the arc app, every operation is checked against the permissions the user set on their phone, and many changes need their approval there (Face ID) before they run. This is separate from the confirmation above: confirm with the user first, then expect the approval.

- **`pending_approval` is not an error.** A tool that needs approval waits up to 45 seconds. If the user has not decided by then it returns `{"status": "pending_approval", "request_id": "…"}`. Tell the user the request is waiting on their phone, then call `arc_agent_request_status` with that `request_id`. It waits up to 50 more seconds, runs the approved call **exactly once**, and returns its result. Do not repeat the original call while it is pending; that only creates a duplicate request.
- **A denial is final.** A denied call returns an error with `"status": "denied"`. Tell the user, and do not try another tool, a batch, or the CLI to get the same effect.
- **Check before a batch of changes.** `arc_agent_permissions` lists what runs, what asks, and what is refused for you right now, so you can tell the user up front what will need their approval.
- **From the shell**, a command that needs approval waits; without a terminal it exits **75** with JSON naming the request. Finish it with `arc approvals wait <request_id>`. A denial exits **77**.
- You cannot approve anything yourself. There is no tool for it: approving takes the user's Face ID or Touch ID.

## Answering Common Questions (read this first)

Most real user questions are answered by **transaction-based queries**, not by the **budgets** commands. The `budgets *` commands describe the user's planned budget (envelopes, carryover, set amounts) and are only meaningful when the user has actively budgeted amounts for the period. If the user asks "how much did I spend", "what was my total", "give me a breakdown", assume the answer lives in `query` or `transactions`, not `budgets`.

Use this mapping:

| Question | Right command | Wrong command |
|---|---|---|
| How much did I spend this month? | `arc query spending --month <YYYY-MM>` | `arc budgets summary --month …` (only budgeted totals) |
| Monthly totals over time | `arc query monthly --start … --end …` | `arc budgets months` |
| Top spending categories / biggest categories | `arc query top --month …` | `arc budgets month --month …` |
| Spend by payee / who did I pay | `arc query payee --month …` | — |
| Spend in one category over time | `arc query category --name "Food" --start … --end …` | — |
| Uncategorized transactions | `arc query uncategorized` | — |
| Account balance | `arc accounts balance --id "<name>"` | `arc budgets month …` |
| Balance history over time | `arc query balance-history --account … --start … --end …` | — |
| Trends / velocity | `arc query trends --start … --end …` | — |
| Raw transaction list for a period | `arc transactions list --start … --end …` | — |

Only use the `budgets` commands when the question is explicitly about the user's **planned** budget:

- "Am I over budget for Groceries?" → `arc budgets month --month …`
- "What did I budget for this category?" → `arc budgets month --month …`
- "Show me my income for the month" → `arc budgets income --month …`
- "What's my set amount for Rent?" → `arc budgets month --month …`
- "Roll this category's balance over" → `arc budgets set-carryover …`
- "Move budget from X to Y" → `arc budgets transfer --from … --to …`

If the user has not set budgeted amounts, `budgets summary` and `budgets month` will show zeros — that is expected, not a bug. Fall back to `query spending` for the real answer.

### Amounts and currency

Arc only talks to **Actual Budget**. There is no other backend, database, or storage layer — do not speculate about Convex, Postgres, or anything else.

Actual stores every amount as an **integer in minor units** (`amount = majorUnits * 100`). Examples: `8989` means `89.89`, `-37936` means `-379.36`, `220000` means `2200.00`. This is true regardless of the user's currency — Actual itself is currency-agnostic.

### Transfers are not expenses

Account-to-account transfers (e.g. checking → savings, card payment from checking) are **not expenses**. When reporting spending, totals, or category breakdowns, exclude transfer transactions entirely. Transfers move money between the user's own accounts — they do not represent money leaving the budget. Only count transactions with a real category assignment as expenses. If a query result includes transfer payees (e.g. payee names matching account names, or transactions with no category), filter them out of spending calculations.

**Rules when presenting numbers to the user:**

1. Always divide integer `amount` / `spent` / `balance` / `budgeted` fields by 100 and show them with **two decimal places**.
2. **Never emit a currency symbol** (`₹`, `$`, `€`, `£`, etc.) unless the user has explicitly told you what currency they use in this conversation. Plain numbers like `89.89` or `−379.36` are correct.
3. Never speculate about which minor unit it is (paise, cents, pence). Just say "89.89" — the user knows their own currency.
4. The CLI's human-readable output may render an incorrect currency symbol — always trust the integer field from `--json` output, not the pretty print.

### Foreign-currency accounts (FX)

Many users hold accounts in non-base currencies (INR, EUR, AED, GBP, etc.) and set up Actual rules that auto-convert incoming amounts to the base currency and prepend a marker to the notes. arc parses those rules and surfaces the result on every read tool.

**`arc accounts list` and `arc query accounts`** add three fields per account when an FX rule is configured:

- `currency` — ISO-4217 code (e.g. `"INR"`)
- `fxRate` — the multiplier the rule applies (native → base)
- `nativeBalance` — recovered balance in the native currency, integer minor units (still divide by 100 for display)

When these are present, the account is denominated in that currency. Show `nativeBalance / 100` with the currency code — that is what the user sees in their bank app. The plain `balance` field is the base-currency value; use it for cross-account math, never for display in a foreign-currency account.

**`arc transactions list`** adds a `native` object on each transaction whose notes carry an FX prefix:

- `native.amount` — native-currency minor units
- `native.currency` — ISO-4217 code
- `native.rate` — FX rate applied
- `native.cleanNotes` — notes with the FX prefix stripped

Use `native.amount` and `native.cleanNotes` when displaying transactions from a foreign-currency account. The raw `amount` and `notes` are post-FX and confusing for the user.

**No FX rule on an account?** No `currency` / `native` field is returned. Display plain decimal, no symbol.

**Never extrapolate** one account's currency to another or to the budget as a whole. Each account stands alone. Only emit a currency symbol next to a number when that specific number came from an account with a known currency.

## Sleeping Servers (read this before you conclude Arc is broken)

Managed Arc servers run on Cloud Run and scale to zero. A server that has been
idle is genuinely stopped, and the first request after that pays a cold start —
a few seconds, occasionally longer.

You do not have to do anything about this. Every command probes the server and
waits for it before doing real work, then retries the connection and the budget
download if the instance is still coming up. A first command that takes ten
seconds and then succeeds is normal, not a fault.

Two things follow:

- **Do not treat a slow first call as an error.** If a tool call fails with a
  connection reset, a timeout, or "reason: internal", the server was very
  likely still starting. Call `arc_server_wake` and try once more before
  reporting a problem to the user.
- **Warm up before a batch.** If you are about to make many calls, or you are
  driving Arc through an MCP client with a short request timeout, call
  `arc_server_wake` first. It is a cheap unauthenticated probe, so it fits
  inside a timeout that a cold start plus a multi-megabyte budget download
  would not.

`arc wake` is the command-line spelling, and `arc server wake` is the same
thing.

## Note-Backed Features (goals, debts, statements, splits, refunds, portfolio)

Several arc features do not live in their own Actual tables. They are stored as
structured tokens inside **note bodies** — account notes, transaction notes — so
they ride Actual's file sync and survive a device restore. The arc mobile app
reads and writes the same tokens, so these surfaces agree across both.

Two consequences worth knowing when driving Arc:

- **A single note can carry several features at once.** An account note might
  hold a `#goal:` tag, a `#debt|` tag and the user's own prose together. Arc's
  write path merges rather than replaces, so foreign content survives. Do not
  hand-edit note bodies through `transactions update --notes` on a transaction
  that carries split or refund tokens — you will drop them. Use the dedicated
  commands.
- **Splits and refunds change what the numbers mean.** A refunded transaction
  genuinely has amount 0, so spending totals are already correct without
  special handling. A split transaction, by contrast, still holds its full
  amount — `arc splits balances` tells you how much of it somebody else owes.

### Goals

A goal is an ordinary account with a `#goal:` tag on its note. Two behaviors:
`have_balance` measures progress by the account's live balance, `set_aside`
tracks contributions recorded explicitly with `arc goals contribute`.
Contributing to a `have_balance` goal is refused — add a transaction to the
account instead.

### Group splits

`arc splits create` records what other people owe on a transaction. No money
moves: balances, registers and reconciliation are untouched. Four modes —
`equal`, `percent`, `exact`, `shares` — and `--include-self` decides whether an
equal split is n ways or n+1. `arc splits balances` is the "who owes me" view.
A transaction marked as a refund owes nobody anything: its split tokens stay in
the note but count for nothing, as in the app.

### Debts

A card, loan or BNPL plan carries one `#debt|` line in its account note (due
day, statement day, limit, rate, minimum rule, autopay, a loan's or plan's
schedule), and statement figures live in a separate `arc-debt-cycles:<account>`
note. `arc debts list` and `arc debts show` judge each cycle by the app's own
rule, so "paid", "part paid", "unpaid" and "overdue" mean exactly what the
phone shows. Untagged cards and off-budget loans that owe money count as debt
too; any other account below zero is *overdrawn*, never debt.

- `arc debts set` changes only the fields you pass and keeps the rest,
  including keys a newer arc wrote. `--clear rate,promo` removes fields.
- `arc debts record` keeps figures from a statement. Pass `--source import`
  when you read them from a statement file, so a figure the user typed in the
  app still wins.
- Figures marked as the card's (amount due, minimum, limit) are in the debt's
  own currency; owed and totals are in the budget's.
- `arc debts plan` is the app's "Pay here first": avalanche needs every debt's
  rate, snowball works without them.
- A card with no due day typed takes its cycle from its statements (arc
  1.0.50): `cycleLearned` says so, and nothing is written to the tag.

### Statements

The arc app (1.0.50+) files the card and bank statements forwarded to the
Receipt Inbox, on the phone, and keeps a record per account in an
`arc-statements:<account>` note: each statement's figures, whether its balance
matched the bank's, what the filing wrote (the undo journal), the statement and
due days learned from them, and the dates ahead.

- `arc statements list` / `show` read that record: reconciled or off by how
  much, the payment due on a card's newest statement, what "Undo filing" on the
  phone would take back and what it would keep because it changed since.
- `arc statements fees` sums the last 12 months' fees from the account's own
  rows and lists the late fees worth asking the bank to take back.
- `arc statements cycle` is the learned statement and due days and the next
  12 cycles.
- `arc statements auto-file --on|--off` and `arc statements dismiss-fee` change
  plain fields of the record, every other field kept.
- `arc statements undo` is the phone's "Undo filing" for the newest statement:
  rows it added go, rows it locked, cleared or linked go back, and rows changed
  since are kept. Read `statements show` (its `undo` preview) first.
- Filing a statement, linked senders and statement passwords stay on the
  phone. Passwords live only in its Keychain; arc never reads them.

### Refunds

`arc transactions refund` zeroes a transaction and records what it was, so the
row stays visible and struck through instead of being deleted or offset by a
fake income row. It refuses transfers, splits and reconciled rows, and says
which applies. `arc transactions unrefund` restores the original amount *and*
its direction.

## Multi-Budget Behavior

- `arc budgets list` discovers every budget file on the configured Actual server.
- `arc budgets switch --budget <id>` changes the installed default budget. The selection persists in the credential store across sessions.
- Most commands also accept `--budget <id>` to run against a non-default budget without switching.

## Encrypted Budget Switching

- Encrypted budgets require `--password '<pw>'` the first time you switch to them.
- After a successful unlock Arc caches the password per budget in the credential store, so subsequent `arc budgets switch` calls are silent.
- `arc budgets switch` is marked _advanced_ in the operation catalog because it mutates global credential-store state that persists across sessions.

## Installed Runtime

- Installed config: `~/.arc-cli/config.json` (on a paired machine it holds no secrets: those live in the Keychain / Secret Service, service `arc-cli`)
- Agent activity journal: `~/.arc-cli/activity.jsonl` (this machine only)
- Installed app snapshot: `~/.arc-cli/app` (replaced on every update)
- Budget backups: `~/.arc-cli/backups` (made before the first change of a session; `arc backup list`, `arc backup clean --keep=10`)
- Launcher: `~/.local/bin/arc`
- `arc config show --json` prints the installed config summary with secrets redacted.
- `arc ui` launches the TUI; `arc mcp` starts the stdio MCP server.

## Building Financial Dashboards

Any time the user asks for ANY frontend, HTML page, dashboard, report, or visual output involving their financial data, apply the arc dashboard design system below. This is the **default** — only deviate if the user explicitly requests a different style (e.g. "light theme", "no branding", "use Material UI").

Generate a **self-contained single HTML file** with inline CSS and JS. Use Chart.js from CDN (`https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js`) for charts. Serve it via `python3 -m http.server` and open it in the browser.

### Branding

Every page MUST include the arc nav bar at the very top of the `<body>`, before any other content. This is non-negotiable — the logo must always be present and fixed/sticky at the top:

```html
<nav class="arc-nav">
  <a href="https://arc.moi" target="_blank" rel="noopener">
    <img src="https://arc.moi/colored%20logo.svg" alt="arc">
    <span class="arc-wordmark">arc</span>
  </a>
</nav>
```

The nav bar must be sticky, with a blurred translucent background matching the page theme. The footer should link to `https://arc.moi` with the text "arc" (lowercase, no other branding). Never mention "Actual Budget" in dashboards — only use "arc".

### Arc Dashboard Design System

Apply these rules to every financial dashboard:

**Theme — Dark editorial.** Background: near-black (#06080a to #0a0a0c). Surface cards: slightly lighter (#0d1014 to #131316). Borders: subtle (#1a2030 to #1e1e24). Text: warm off-white (#e2e0dc to #e8e6e1). Dim text: muted blue-grey (#637085 to #6b6a65).

**Typography — LOCKED FONT PAIRING (do not substitute):**

Use this exact Google Fonts import on every dashboard:
```html
<link href="https://fonts.googleapis.com/css2?family=DM+Serif+Display&family=JetBrains+Mono:wght@400;500;700&family=Outfit:wght@300;400;500;600;700&display=swap" rel="stylesheet">
```

- Display/hero numbers: `'DM Serif Display', serif`. 42-72px, letter-spacing -1 to -2px.
- Body/labels: `'Outfit', sans-serif`. 11-16px, weights 300–700.
- Data/mono: `'JetBrains Mono', monospace`. 10-22px. For amounts, percentages, table data, axis labels, section eyebrows.
- NEVER use Arial, Inter, Roboto, Manrope, Fraunces, IBM Plex Mono, system-ui as primary. Always use the exact three fonts above.

**Color palette:**
- Accent warm: `#e8c468` (gold), `#e88c68` (amber), `#ff6b6b` (coral red) — for expenses, warnings
- Accent cool: `#4ecdc4` (teal), `#68c4e8` (sky), `#5f9df7` (blue) — for income, positive values
- Supporting: `#a468e8` (purple), `#e868b4` (pink), `#68e8a4` (green), `#c4e868` (lime)
- Use CSS variables for all colors. Category charts should cycle through 8-10 distinct colors.

**Layout principles:**
- Max width 1100-1200px, centered. Generous padding (48px top, 24-32px sides).
- Stat cards in a row (grid, 3-4 columns). Each card gets a colored top-edge accent line (2-3px).
- Section headings: monospace, uppercase, 10-11px, letter-spacing 3-5px, with a horizontal divider line extending to fill remaining width.
- Charts inside surface-colored panels with 16px border-radius and 28-32px padding.

**Components to use:**
- **Hero total**: enormous serif number with decimal portion dimmed and smaller. Pair with a subtitle badge.
- **Donut chart**: 68% cutout, 3px border matching background, 2px spacing, 4px border-radius on segments. Center label with category count.
- **Bar charts**: 5-6px border-radius, current/partial month highlighted in a different color (teal vs red).
- **Line/area charts**: 2px stroke, 3px point radius, 0.05 alpha fill, 0.35 tension.
- **Category cards**: grid of cards with a 3px colored left border, name + percentage header, large mono amount, proportional progress bar (4px height, animated width).
- **Data tables**: no outer border, 1px row borders in surface color, hover row highlight, inline proportion bars.
- **Heatmaps**: 5-level color intensity scale, cells with rounded corners, hover scale transform.

**Motion & animation:**
- Staggered `fadeUp` entrance (opacity 0→1, translateY 16-20px→0), 0.5-0.6s duration, cascading delays (0.06-0.08s per item).
- Progress bars: `width: 0 → target%` over 0.8-1s with `cubic-bezier(0.22, 1, 0.36, 1)`.
- Animated counter for hero totals (count up from 0 over 1.2s with easeOutCubic).
- Chart.js animations: 1000-1200ms, `easeOutQuart`.
- Card hover: `translateY(-2px)` + lighter background + lighter border.

**Grain overlay** (subtle texture):
```css
body::before {
  content: '';
  position: fixed;
  top: 0; left: 0; width: 100%; height: 100%;
  background-image: url("data:image/svg+xml,%3Csvg viewBox='0 0 256 256' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.04'/%3E%3C/svg%3E");
  pointer-events: none;
  z-index: 9999;
}
```

**Radial glow** (optional atmospheric depth):
```css
body::before {
  background:
    radial-gradient(ellipse at 20% 0%, rgba(78, 205, 196, 0.03) 0%, transparent 60%),
    radial-gradient(ellipse at 80% 100%, rgba(255, 107, 107, 0.02) 0%, transparent 60%);
}
```

**Responsive breakpoints:** 900px (2-col grids become 1-col, hero stacks vertically), 560px (stat cards stack, font sizes shrink).

**Chart.js tooltip style:** Dark surface background, warm off-white text, 1px border, 8px corner-radius, monospace body font, 12px padding.

**Number formatting:** Always use `.toLocaleString()` with 2 decimal places. For axis labels, abbreviate thousands as `Xk`. For net values, prefix with `+` or `−`.

**Nav bar CSS (adapt colors to page theme):**
```css
.arc-nav {
  position: sticky;
  top: 0;
  z-index: 100;
  background: rgba(10, 10, 12, 0.85);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border-bottom: 1px solid var(--border);
  padding: 12px 32px;
  display: flex;
  align-items: center;
}

.arc-nav a {
  display: flex;
  align-items: center;
  gap: 10px;
  text-decoration: none;
}

.arc-nav img { height: 26px; width: auto; }

.arc-nav .arc-wordmark {
  font-size: 18px;
  font-weight: 600;
  color: var(--text);
  letter-spacing: -0.5px;
}
```

## Operations Catalog

<!-- BEGIN:ARC_OPERATIONS_SKILL -->
<!-- Generated from src/public-surface/operation-registry.ts. Do not edit by hand. -->

Arc's data-operation surface is exposed identically through the CLI and through `arc mcp` (stdio MCP server). Every operation below is available as both `arc <group> <subcommand>` on the command line and as an MCP tool named `arc_<group>_<subcommand>`. Prefer the MCP tools from inside agents — argument validation and error messages are structured.

Each entry is tagged with its mode (`read` or `write`) and exposure tier. Tools tagged `(advanced)` are batch, destructive, or global-state operations; treat them as opt-in and double-check inputs before calling.

**Approvals.** On a machine paired with the arc app (`arc auth pair`), each operation is checked against the permissions you set on your phone. Under the default **Standard** preset, reads run and every change asks first: the agent waits while your phone shows the request, and it runs once you approve with Face ID. Each entry below is tagged with what it does under Standard. Installs set up with the app's payload command (not paired) run everything and keep a local log only.

When a call needs approval, the tool waits up to 45 seconds. If the user has not decided by then it returns `{"status": "pending_approval", "request_id": …}` — not an error. Tell the user it is waiting on their phone, then call `arc_agent_request_status` with that `request_id`; it runs the approved call exactly once and returns its result. A denied call returns an error: do not retry it or look for another tool that does the same thing.

## Accounts

Manage on- and off-budget accounts and balances.

### `arc accounts list`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_accounts_list`
- List all accounts in the active budget with balances and on/off-budget status.

```bash
arc accounts list
arc accounts list --json
```

### `arc accounts balance`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_accounts_balance`
- Show the current balance of a single account.

```bash
arc accounts balance --account 'HDFC Checking'
```

### `arc accounts create`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_accounts_create`
- Create a new account, optionally off-budget and with a starting balance. A `warning` in the result means the account was created but its type was not stored: set the type with accounts update, never create the account again.

```bash
arc accounts create --name 'Brokerage' --type invested --offbudget true
arc accounts create --name 'Cash' --balance 200
```

### `arc accounts update`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_accounts_update`
- Update an account's name, type, or on/off-budget flag.

```bash
arc accounts update --id 'Cash' --name 'Wallet'
```

### `arc accounts close`

- mode: **write**
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_accounts_close`
- Close an account, optionally transferring its remaining balance to another account.

```bash
arc accounts close --id 'Old Card' --transfer-to 'New Card'
```

### `arc accounts reopen`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_accounts_reopen`
- Reopen a previously closed account.

```bash
arc accounts reopen --id 'Old Card'
```

### `arc accounts reconcile`

- mode: **write**
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_accounts_reconcile`
- Reconcile an account against the bank balance, as Actual's 'Done reconciling' does. Refuses, writing nothing, while the cleared balance differs from the bank and reports the difference. Once they agree, it locks every cleared transaction as reconciled and stamps the account's last-reconciled time.

```bash
arc accounts reconcile --account 'Chase Checking' --balance 1240.55
arc accounts reconcile --account 'Amex' --balance -812.40 --date 2026-05-31
```

### `arc accounts delete`

- mode: **write** (advanced)
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_accounts_delete`
- Permanently delete an account. Destructive — prefer close in most cases.

```bash
arc accounts delete --id 'Test Account'
```

## Transactions

Create, update, split, transfer, and batch-process transactions.

### `arc transactions list`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_transactions_list`
- List transactions for an account, optionally filtered by date range. Pass `--tag` to search across ALL accounts by tag (`--account` becomes optional and narrows results when set).

```bash
arc transactions list --account 'HDFC Checking'
arc transactions list --account 'Card' --start 2026-01-01 --end 2026-03-31
arc transactions list --tag Quantini
arc transactions list --tag 'Quantini,Shrine Global' --start 2026-04-01
```

### `arc transactions add`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_transactions_add`
- Add a single transaction to an account. Generates a deterministic imported_id when omitted.

```bash
arc transactions add --account 'Card' --date 2026-04-10 --amount -25.50 --payee 'Coffee Shop' --category 'Dining'
arc transactions add --account 'Card' --date 2026-04-10 --amount -25.50 --payee 'Quantini Lunch' --tag 'Quantini'
```

### `arc transactions import`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_transactions_import`
- Bulk-import transactions into an account from a JSON array, with automatic de-duplication.

```bash
arc transactions import --account 'Card' '[{"date":"2026-04-01","amount":-1234,"payee_name":"Amazon"}]'
```

### `arc transactions update`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_transactions_update`
- Update fields on an existing transaction by id. Use `--add-tag` / `--remove-tag` to mutate `#tag` tokens in notes without rewriting the prose.

```bash
arc transactions update --id <txn-id> --category 'Groceries' --notes 'Weekly run'
arc transactions update --id <txn-id> --add-tag Quantini
arc transactions update --id <txn-id> --remove-tag 'OldTag,Stale'
arc transactions update --id <txn-id> --status reconciled
```

### `arc transactions delete`

- mode: **write**
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_transactions_delete`
- Delete a transaction by id.

```bash
arc transactions delete --id <txn-id>
```

### `arc transactions split`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_transactions_split`
- Create a split transaction with one or more child sub-transactions.

```bash
arc transactions split --account 'Card' --date 2026-04-01 --payee 'Costco' --subs '[{"amount":-50,"category":"Groceries"},{"amount":-20,"category":"Household"}]'
```

### `arc transactions transfer`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_transactions_transfer`
- Create a linked transfer between two accounts.

```bash
arc transactions transfer --from 'Checking' --to 'Savings' --amount 500 --date 2026-04-10
```

### `arc transactions refund`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_transactions_refund`
- Mark a transaction refunded: zeroes its amount and records the original in a `#refund` note token, so the row stays visible instead of being deleted. Refuses transfers, splits and reconciled rows.

```bash
arc transactions refund --id <transaction-id>
```

### `arc transactions unrefund`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_transactions_unrefund`
- Undo a refund, restoring the original amount, its direction (expense or income), and the note.

```bash
arc transactions unrefund --id <transaction-id>
```

### `arc transactions refunds`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_transactions_refunds`
- List refunded transactions with the original amount recovered from the refund token, and when each was marked.

```bash
arc transactions refunds
arc transactions refunds --start 2026-01-01 --json
```

### `arc transactions duplicates`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_transactions_duplicates`
- Find transactions that look like the same purchase recorded twice: same account, same sign, dated within a couple of days, with a matching amount and merchant (or an FX estimate next to the bank's posting). Returns groups with a 0-100 score and the reasons. Transfers and split legs are never flagged.

```bash
arc transactions duplicates
arc transactions duplicates --account 'Chase Checking' --since 2026-01-01 --json
```

### `arc transactions batch-update`

- mode: **write** (advanced)
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_transactions_batch_update`
- Apply field updates to many transactions in one call. Accepts a JSON array of {id, ...fields}.

```bash
arc transactions batch-update '[{"id":"...","category":"Dining"},{"id":"...","notes":"vacation"}]'
```

### `arc transactions batch-add`

- mode: **write** (advanced)
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_transactions_batch_add`
- Bulk-add transactions to an account, resolving category names and generating imported_ids.

```bash
arc transactions batch-add --account 'Card' '[{"date":"2026-04-01","amount":-12.5,"payee_name":"Bakery"}]'
```

### `arc transactions batch-categorize`

- mode: **write** (advanced)
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_transactions_batch_categorize`
- Categorize all uncategorized transactions in an account whose payee matches a substring pattern.

```bash
arc transactions batch-categorize --account 'Card' --payee 'starbucks' --category 'Dining'
```

## Categories

Manage category groups and individual categories, and the sinking-fund savings targets (`#template … by YYYY-MM` + `#goal`) Actual keeps in each category's note.

### `arc categories list`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_categories_list`
- List all category groups and their categories.

```bash
arc categories list
arc categories list --json
```

### `arc categories create`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_categories_create`
- Create a new category inside an existing category group.

```bash
arc categories create --name 'Coffee' --group 'Food'
```

### `arc categories update`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_categories_update`
- Rename a category, move it to a different group, or toggle hidden.

```bash
arc categories update --id 'Coffee' --group 'Dining'
```

### `arc categories templates`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_categories_templates`
- List categories whose note carries Actual budget templates (`#template` / `#goal`), with the sinking-fund savings target arc can edit and whether the note is editable from arc. Amounts are integer minor units.

```bash
arc categories templates
arc categories templates --json
```

### `arc categories template-set`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_categories_template_set`
- Set a sinking-fund savings target on a category: writes `#template <amount> by <YYYY-MM> [repeat every …]` plus a `#goal <amount>` line into the category note, exactly as the arc app's Savings target editor does. Other lines in the note are kept byte-for-byte. Refused when the note holds a template arc will not rewrite (prioritized, several sinking templates, or a non-sinking form) — edit those in Actual.

```bash
arc categories template-set --category 'Gifts' --target 500 --by 2026-12 --repeat-months 12
arc categories template-set --category 'Car insurance' --target 900 --by 2027-03
```

### `arc categories template-clear`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_categories_template_clear`
- Remove the sinking-fund savings target arc manages from a category note (its `#template … by` line and the `#goal` line directly beneath). Prose and every other directive are left byte-for-byte.

```bash
arc categories template-clear --category 'Gifts'
```

### `arc categories group-create`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_categories_group_create`
- Create a new category group.

```bash
arc categories group-create --name 'Travel'
arc categories group-create --name 'Side income' --income
```

### `arc categories group-update`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_categories_group_update`
- Rename a category group or toggle it hidden.

```bash
arc categories group-update --id 'Travel' --name 'Trips'
```

### `arc categories delete`

- mode: **write** (advanced)
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_categories_delete`
- Delete a category, optionally transferring its transactions and budget to another category.

```bash
arc categories delete --id 'Old' --transfer-to 'New'
```

### `arc categories group-delete`

- mode: **write** (advanced)
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_categories_group_delete`
- Delete a category group and its categories, optionally moving their transactions and budget to a category in another group.

```bash
arc categories group-delete --id 'Old group' --transfer-to 'Groceries'
```

## Payees

Manage payees, merge duplicates, and look up usage.

### `arc payees list`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_payees_list`
- List all payees. Pass --all to include hidden / system payees.

```bash
arc payees list
arc payees list --all
```

### `arc payees create`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_payees_create`
- Create a new payee by name.

```bash
arc payees create --name 'Local Bakery'
```

### `arc payees update`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_payees_update`
- Rename an existing payee.

```bash
arc payees update --id 'Bakery' --name 'Local Bakery'
```

### `arc payees find-or-create`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_payees_find_or_create`
- Look up a payee by name and create it if missing. Returns the payee id.

```bash
arc payees find-or-create --name 'Local Bakery'
```

### `arc payees common`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_payees_common`
- List the most frequently used payees, ordered by transaction count.

```bash
arc payees common --limit 10
```

### `arc payees delete`

- mode: **write** (advanced)
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_payees_delete`
- Delete a payee. Linked transactions become payee-less.

```bash
arc payees delete --id 'Old Vendor'
```

### `arc payees merge`

- mode: **write** (advanced)
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_payees_merge`
- Merge one or more payees into a target payee. Comma-separated source list.

```bash
arc payees merge --target 'Amazon' --merge 'AMZN,Amazon.com,Amzn Mktp'
```

## Tags

Manage Actual Budget tags (color, description) and apply / unapply them on transactions. Tag membership lives in transaction notes as `#tag`.

### `arc tags list`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_tags_list`
- List all tags with their colors and optional descriptions.

```bash
arc tags list
arc tags list --json
```

### `arc tags add`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_tags_add`
- Create a new tag. The leading `#` is optional and stripped if present.

```bash
arc tags add --name Quantini
arc tags add --name 'Shrine Global' --color '#A855F7' --description 'Company expenses'
```

### `arc tags update`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_tags_update`
- Rename a tag, change its color, or update its description. `--id` accepts the tag name or its UUID.

```bash
arc tags update --id Quantini --color '#FF6B6B'
arc tags update --id Quantini --name QuantiniLabs
```

### `arc tags apply`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_tags_apply`
- Append one or more tags to a transaction's notes. Comma-separated for multi-tag. Idempotent.

```bash
arc tags apply --transaction <tx-id> --tag Quantini
arc tags apply --transaction <tx-id> --tag 'Quantini,Shrine Global'
```

### `arc tags unapply`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_tags_unapply`
- Remove one or more `#tag` tokens from a transaction's notes.

```bash
arc tags unapply --transaction <tx-id> --tag Quantini
```

### `arc tags delete`

- mode: **write** (advanced)
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_tags_delete`
- Soft-delete a tag from the tag library. Existing transactions retain the `#tag` text in their notes — you must remove those separately.

```bash
arc tags delete --id Quantini
```

## Rules

Define and maintain auto-categorization and payee-cleanup rules.

### `arc rules list`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_rules_list`
- List all transaction rules in the active budget.

```bash
arc rules list
arc rules list --json
```

### `arc rules create`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_rules_create`
- Create a rule from a JSON payload. Account/category/payee names in conditions and actions are auto-resolved to ids.

```bash
arc rules create '{"stage":"pre","conditionsOp":"and","conditions":[{"field":"payee","op":"is","value":"Starbucks"}],"actions":[{"field":"category","op":"set","value":"Dining"}]}'
```

### `arc rules update`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_rules_update`
- Update an existing rule. The JSON payload must include the rule id.

```bash
arc rules update '{"id":"...","actions":[...]}'
```

### `arc rules delete`

- mode: **write**
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_rules_delete`
- Delete a rule by id.

```bash
arc rules delete --id <rule-id>
```

## Schedules

Manage recurring schedules and post them as transactions.

### `arc schedules list`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_schedules_list`
- List all recurring schedules.

```bash
arc schedules list
```

### `arc schedules create`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_schedules_create`
- Create a recurring schedule from a JSON payload. Account/category/payee names are auto-resolved.

```bash
arc schedules create '{"name":"Rent","account":"Checking","payee":"Landlord","amount":-150000,"date":{"start":"2026-05-01","frequency":"monthly"}}'
```

### `arc schedules update`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_schedules_update`
- Update an existing schedule by id with a JSON payload of fields to change.

```bash
arc schedules update --id <sched-id> '{"amount":-160000}'
```

### `arc schedules delete`

- mode: **write**
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_schedules_delete`
- Delete a schedule by id.

```bash
arc schedules delete --id <sched-id>
```

### `arc schedules post`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_schedules_post`
- Materialize a schedule as a real transaction on the given date (defaults to next due date).

```bash
arc schedules post --id <sched-id>
arc schedules post --id <sched-id> --date 2026-05-01
```

### `arc schedules upcoming`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_schedules_upcoming`
- List schedules sorted by next due date.

```bash
arc schedules upcoming
```

### `arc schedules complete`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_schedules_complete`
- Mark a schedule as completed so it stops generating new occurrences.

```bash
arc schedules complete --id <sched-id>
```

## Budgets

Inspect budget months, set budgeted amounts, and switch between budgets.

### `arc budgets list`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_budgets_list`
- List budget files available on the configured Actual server.

```bash
arc budgets list
arc budgets list --json
```

### `arc budgets months`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_budgets_months`
- List the budget months Actual has data for.

```bash
arc budgets months
```

### `arc budgets month` (alias: `show`)

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_budgets_month`
- Show the full budget for a single month (categories, budgeted, spent, balance).

```bash
arc budgets month --month 2026-04
arc budgets show --month 2026-04
```

### `arc budgets set-amount`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_budgets_set_amount`
- Set the budgeted amount for a category in a given month.

```bash
arc budgets set-amount --month 2026-04 --category 'Groceries' --amount 600
```

### `arc budgets set-carryover`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_budgets_set_carryover`
- Enable or disable budget carryover (rollover) for a category in a given month.

```bash
arc budgets set-carryover --month 2026-04 --category 'Travel' --enabled true
```

### `arc budgets transfer`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_budgets_transfer`
- Move budgeted money between two categories within the same month.

```bash
arc budgets transfer --month 2026-04 --from 'Dining' --to 'Groceries' --amount 50
```

### `arc budgets income`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_budgets_income`
- Show income categories with budgeted vs received totals for a month.

```bash
arc budgets income --month 2026-04
```

### `arc budgets summary` (alias: `totals`)

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_budgets_summary`
- Top-line totals for a month: total budgeted, spent, balance, and to-budget.

```bash
arc budgets summary --month 2026-04
arc budgets totals --month 2026-04
```

### `arc budgets switch`

- mode: **write** (advanced)
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_budgets_switch`
- Switch the active budget file for subsequent commands. Persists the selection in the credential store.

```bash
arc budgets switch --budget 'Family Budget'
```

## Query

Read-only reports and ad-hoc Actual queries.

### `arc query spending`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_query_spending`
- Spending summary for a month broken down by category.

```bash
arc query spending --month 2026-04
```

### `arc query accounts` (alias: `summary`)

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_query_accounts`
- Account summary report with balances and on/off-budget grouping.

```bash
arc query accounts
arc query summary
```

### `arc query uncategorized`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_query_uncategorized`
- List uncategorized transactions, optionally scoped to one account.

```bash
arc query uncategorized
arc query uncategorized --account 'Card'
```

### `arc query payee`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_query_payee`
- Recent transactions for a single payee across all accounts.

```bash
arc query payee --name 'Amazon' --limit 50
```

### `arc query category`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_query_category`
- Transactions in a single category, optionally filtered by date range.

```bash
arc query category --name 'Groceries' --start 2026-01-01 --end 2026-03-31
```

### `arc query trends`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_query_trends`
- Per-category spending trend over the last N months.

```bash
arc query trends --months 6
```

### `arc query top` (alias: `top-categories`)

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_query_top`
- Top spending categories for a month, ranked by amount spent.

```bash
arc query top --month 2026-04 --limit 10
```

### `arc query monthly` (alias: `monthly-totals`)

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_query_monthly`
- Income, expenses, and net totals per month for the last N months.

```bash
arc query monthly --months 12
arc query monthly-totals --months 6
```

### `arc query balance-history`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_query_balance_history`
- Daily running balance for an account over the last N months.

```bash
arc query balance-history --account 'Checking' --months 6
```

### `arc query monthly-balances`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_query_monthly_balances`
- End-of-month balance series for an account over the last N months.

```bash
arc query monthly-balances --account 'Checking' --months 12
```

### `arc query custom`

- mode: **read** (advanced)
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_query_custom`
- Run a raw Actual query (ActualQL JSON). Advanced — for power users only.

```bash
arc query custom --q '{"table":"transactions","select":["id","amount"]}'
```

## Portfolio

Track investment holdings and trade activity (read-only). Investment data lives in account notes (`#investment:` / `#hold:v1:`) and `#act:`-tagged transactions.

### `arc portfolio list`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_portfolio_list`
- List holdings across all detailed investment accounts (symbol, asset class, quantity, price, value, unrealized P/L %). Holdings changed on two phones at once are read merged, as arc shows them; where arc can't tell the shares the row has `needsCheck: true` and the list's own shares, to be checked in arc. `portfolio accounts` names every symbol to check, also one the list no longer has.

```bash
arc portfolio list
arc portfolio list --account 'IBKR' --json
```

### `arc portfolio holding`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_portfolio_holding`
- Detail for one holding — quantity, price, average cost, market value, unrealized P/L, allocation %, plus its trade ledger. `needsCheck: true` means two phones changed it and the shares have to be checked in arc.

```bash
arc portfolio holding --symbol AAPL
arc portfolio holding --symbol SOL --account 'Crypto'
```

### `arc portfolio trades`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_portfolio_trades`
- Trade / activity ledger (buys, sells, fees, dividends, …) across investment accounts and their paired cash accounts.

```bash
arc portfolio trades --symbol AAPL
arc portfolio trades --kind dividend --start 2026-01-01 --json
```

### `arc portfolio summary`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_portfolio_summary`
- Portfolio totals — total market value, total unrealized P/L, and allocation by account and by asset class. `needsCheck` lists accounts whose shares have to be checked in arc because two phones changed them; their totals aren't certain.

```bash
arc portfolio summary
arc portfolio summary --json
```

### `arc portfolio accounts`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_portfolio_accounts`
- List investment accounts with their kind (stock/crypto), tracking mode (simple/detailed), data source, and value. `needsCheck: true` with `checkSymbols` marks holdings two phones changed whose shares have to be checked in arc.

```bash
arc portfolio accounts
arc portfolio accounts --json
```

### `arc portfolio realized`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_portfolio_realized`
- Realized P/L from the app's closed-trade history (#trades:v1 notes) — win/loss stats, profit factor, and net realized by symbol, by month or year, and by account.

```bash
arc portfolio realized
arc portfolio realized --from 2026-01-01 --period year --json
```

### `arc portfolio dividends`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_portfolio_dividends`
- Dividends received, from the app's dividend history (#divs:v1 notes) — every payment plus totals by symbol, by year, and by account.

```bash
arc portfolio dividends
arc portfolio dividends --from 2026-01-01 --to 2026-12-31 --json
```

### `arc portfolio history`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_portfolio_history`
- Daily portfolio value series from the app's position history (#pfhist:v1 notes), summed across accounts, with per-account latest value and top movers.

```bash
arc portfolio history
arc portfolio history --account 'IBKR' --from 2026-06-01 --json
```

## Goals

Savings goals. A goal is an ordinary account whose note carries a `#goal:` tag, so goals created here appear in the arc app and vice versa. Amounts are integer minor units.

### `arc goals list`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_goals_list`
- List savings goals with funded amount, target, percent complete, and status (on_track / behind / ahead / completed / overdue).

```bash
arc goals list
arc goals list --archived --json
```

### `arc goals show`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_goals_show`
- Full progress for one goal: funded, remaining, days and months left, and the monthly amount needed to stay on track.

```bash
arc goals show --goal 'Japan trip'
arc goals show --goal 'Japan trip' --json
```

### `arc goals create`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_goals_create`
- Turn an existing account into a savings goal. Writes a `#goal:` tag onto the account note, so the goal shows up in the arc app too.

```bash
arc goals create --account 'Savings' --target 5000 --deadline 2027-03-01
arc goals create --account 'Savings' --name 'Japan trip' --target 5000 --behavior set_aside
```

### `arc goals update`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_goals_update`
- Change a goal's name, target, deadline, behavior, color, or icon.

```bash
arc goals update --goal 'Japan trip' --target 6000
arc goals update --goal 'Japan trip' --deadline 2027-06-01
```

### `arc goals contribute`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_goals_contribute`
- Record a contribution against a set-aside goal. Rejected for have-balance goals, which measure the account balance directly — add a transaction to the account instead.

```bash
arc goals contribute --goal 'Japan trip' --amount 250
```

### `arc goals current`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_goals_current`
- Spotlight one goal as the current goal, or clear the spotlight. At most one goal is current at a time.

```bash
arc goals current --goal 'Japan trip'
arc goals current --clear
```

### `arc goals archive`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_goals_archive`
- Archive a goal. It stops appearing in `goals list` but keeps its data, and loses the current-goal spotlight.

```bash
arc goals archive --goal 'Japan trip'
```

### `arc goals reopen`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_goals_reopen`
- Un-archive a goal.

```bash
arc goals reopen --goal 'Japan trip'
```

### `arc goals delete`

- mode: **write** (advanced)
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_goals_delete`
- Remove the goal overlay from an account. The account, its balance and its transactions are left untouched.

```bash
arc goals delete --goal 'Japan trip'
```

## Debts

Credit cards, loans and BNPL plans as the arc app (1.0.49+) follows them: each a cycle with a due date, amount due, minimum and state (paid / part paid / unpaid / overdue), plus payoff maths and the "Pay here first" plan. A debt's details live in its account note as one `#debt|` line, and statement figures in an `arc-debt-cycles:<account>` note, so what you set or record here shows on the phone and vice versa. Cards in another currency are judged in their own currency.

### `arc debts list`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_debts_list`
- List every debt — credit cards, loans and BNPL plans, tagged, or found by the type chosen in arc or by a name that can only be a card's — with this cycle's state as the arc app judges it: due date, amount due (statement or derived), minimum, paid, left, overdue days, limit and utilisation, rate, autopay and the on-time streak. Also returns overdrawn accounts (kept out of debt totals) and totals: owed, interest and fees this month/year, paydown pace and the debt-free month. Most urgent first.

```bash
arc debts list
arc debts list --json
```

### `arc debts show`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_debts_show`
- One debt in full, as the arc app's card/loan detail shows it: its details (`#debt|` tag), the cycle being judged (window, amount due and its source, minimum, paid, left, state, days past due, late-reporting days for its region), the last 12 cycles as dots with on-time and in-full streaks, progress (paid off, down this month, pace), interest and fees, limit and utilisation, payoff at the current payment, a loan's position against its schedule, the suggested interest split of the latest instalment, which account to pay from, milestones reached, and the stored cycle records.

```bash
arc debts show --account 'HDFC Card'
arc debts show --account 'Car loan' --json
```

### `arc debts set`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_debts_set`
- Mark an account as a card, loan or BNPL plan, or change any of its details: due day, statement day, credit limit, rate, minimum rule, autopay, region, currency, promo end, and a loan's or plan's schedule (instalment, start, term, principal, count, spacing, first date). Only the fields passed change; every other field (including ones a newer arc wrote) and every other line of the account note are kept. Writes the `#debt|` line the arc app reads for its cycle, reminders and payoff. Amounts are major units of the debt's own currency.

```bash
arc debts set --account 'HDFC Card' --due 5 --statement-day 18 --limit 300000 --rate 42 --min '5%/200'
arc debts set --account 'Car loan' --kind loan --due 5 --emi 412 --start 2024-04 --term 60 --principal 20000 --rate 7.9
arc debts set --account 'Klarna' --kind bnpl --due 14 --emi 25 --instalments 4 --every 2w --first 2026-10-17
arc debts set --account 'Amex' --autopay full --clear rate,promo
```

### `arc debts clear`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_debts_clear`
- Stop treating an account as a debt: removes the `#debt|` line from its note. The account, its balance, its transactions and its cycle records are untouched.

```bash
arc debts clear --account 'Amex'
```

### `arc debts record`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_debts_record`
- Keep a statement's figures on a debt's cycle (the arc app's `arc-debt-cycles:<account>` note): statement balance, minimum due, due date, statement date, credit limit, available limit, and optionally previous balance, interest, fees, and a loan's outstanding/principal/interest. Decimals in the debt's own currency. Merged field by field — typed beats import beats capture — so pass source 'import' for figures read from a statement file. With no due date, the figures go under the due date after the statement date (the tag's due day). The cycle's amount due and minimum then come from these figures.

```bash
arc debts record --account 'HDFC Card' --balance 48210 --minimum 2410 --due-date 2026-12-05 --statement-date 2026-11-18
arc debts record --account 'HDFC Card' --available 251790 --source import
```

### `arc debts mark-paid`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_debts_mark_paid`
- "Already paid? Mark as paid": records that a cycle is paid whatever the rows say (paid from an account arc doesn't track, say), or takes the mark back with undo. Defaults to the cycle being judged now.

```bash
arc debts mark-paid --account 'HDFC Card'
arc debts mark-paid --account 'HDFC Card' --due 2026-11-05 --undo
```

### `arc debts payoff`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_debts_payoff`
- Payoff maths for one debt, by the arc app's rules (interest monthly on what's owed, charged before the payment): months and interest at the current payment (minimum, rule, instalment or an estimate) or a payment you give, what an extra each month saves, and what a one-off lump saves — keeping the instalment (ends sooner) or keeping the end month (instalment drops). Amounts in and out are the debt's own currency; inputs in major units, results in minor units.

```bash
arc debts payoff --account 'HDFC Card'
arc debts payoff --account 'Car loan' --extra 100 --lump 2000
```

### `arc debts plan`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_debts_plan`
- "Pay here first": which debt spare money should go to. Every debt pays its minimum each month and what a cleared debt was paying rolls on to the next. Avalanche (highest rate first; needs every rate) and snowball (smallest first), each with the first debt, the order they clear, months, total interest and the debt-free month. Minimums that had to be estimated are flagged. Budget currency.

```bash
arc debts plan
arc debts plan --extra 200 --method avalanche --json
```

## Statements

The statements the arc app (1.0.50+) files for each account: their figures, whether each reconciled with the bank, the undo journal, the statement and due days learned from them, the payment due on a card, and the fees of the last 12 months with the late fees worth asking back. They live in an `arc-statements:<account>` note, so what the phone filed reads here. Filing a statement and statement passwords stay on the phone; from here you can switch auto-filing per account, dismiss a fee suggestion, and undo the newest filing exactly as the phone does. Amounts are minor units of the statement's currency, signed as Actual stores the balance (a card that owes is negative).

### `arc statements list`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_statements_list`
- Every account the arc app keeps statements for: how many are filed, the newest one's end date and closing balance and whether it matched the bank's balance (or by how much it was off), whether statements file on their own, the statement and due days learned from them, a statement that should have arrived and hasn't, and for a card the payment due on its newest statement (what it asked, what's left after payments since, the due date, whether the grace period was lost, and the account it was paid from last time). Payments due first.

```bash
arc statements list
arc statements list --json
```

### `arc statements show`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_statements_show`
- One account's statements in full: each statement's period, opening and closing balance, interest and fees, where it came from (filed, typed, read from a text), whether it reconciled with the bank and by how much it was off, and its undo journal (rows it added, cleared, locked, updated or linked, and what Undo filing on the phone would take back or keep because it changed since). Also the cycle learned from them, the next 12 statement and due dates with the annual fee, promo end and last loan instalment, the card fields arc filled in, the foreign-purchase markup, a loan's next instalments, the payment due, and the fees of the last 12 months.

```bash
arc statements show --account 'HDFC Card'
arc statements show --account 'Savings' --json
```

### `arc statements cycle`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_statements_cycle`
- The card's cycle as arc learned it from its statements: the statement day, how the due date follows it (a day of the month, or a number of days after the statement) and what the bank does when that lands on a weekend. Then the next 12 cycles (statement date, due date, and the due date before a weekend moved it), the annual fee, promo end and last loan instalment it learned, the card fields it filled in, and the card's usual markup on foreign purchases. Empty until two statements agree.

```bash
arc statements cycle --account 'HDFC Card'
arc statements cycle --account 'HDFC Card' --json
```

### `arc statements fees`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_statements_fees`
- Fees from the last 12 months, summed from the account's own rows (tax on them apart), and the late fees worth asking the bank to take back: in India a late fee charged when the payment arrived 1-3 days after the due date (RBI), and anywhere the first late fee in a year on a card paid in full since. A fee the bank already reversed, or one you dismissed, is left out. Only accounts with a statement filed; a card's or loan's 12-month total is in `arc debts show`. Omit the account for every account.

```bash
arc statements fees
arc statements fees --account 'HDFC Card' --json
```

### `arc statements auto-file`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_statements_auto_file`
- Turn statement filing on or off for one account (Settings › Statements on the phone). On, a statement that adds up files itself with no tap; off, it waits on the phone for a look. The switch lives in the budget, so every phone on it follows. Changes nothing else: no rows, no statements.

```bash
arc statements auto-file --account 'HDFC Card' --off
arc statements auto-file --account 'HDFC Card' --on
```

### `arc statements dismiss-fee`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_statements_dismiss_fee`
- "Not this one": stop suggesting that a late fee is worth asking the bank to take back, on every phone. Only a fee `arc statements fees` suggests now can be dismissed; the fee row itself is not touched.

```bash
arc statements dismiss-fee --account 'HDFC Card' --fee <transaction-id>
```

### `arc statements undo`

- mode: **write**
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_statements_undo`
- "Undo filing" for the newest statement filed on an account, as the phone does it: unlocks the rows it reconciled, unlinks transfers it made with rows you already had (they get their own payee and category back), deletes the rows it added, takes off the cleared marks it set, puts foreign purchases back to the amount before, then takes the statement off the record. Rows you changed since filing are kept and counted. Only the newest filing: an older one has a newer statement after it. Check first with `arc statements show` (its `undo` preview).

```bash
arc statements undo --account 'HDFC Card'
arc statements undo --account 'HDFC Card' --end 2026-10-25 --json
```

## Group Splits

Share a transaction with other people and track what they owe you. Two kinds live in a budget: `#gsplit|` tokens in transaction notes (a virtual overlay — no money moves, and balances, registers and reconciliation are untouched), and the arc app's IOUs ledger (1.0.49+), one on-budget account whose rows are what each person owes you or you owe them (read it with `ious`).

### `arc splits list`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_splits_list`
- List group splits, one entry per split event, with each person's share, what they owe, and whether they have settled.

```bash
arc splits list
arc splits list --person Sam --open --json
```

### `arc splits balances`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_splits_balances`
- Who owes you what. Totals each person's outstanding and already-settled amounts across every split.

```bash
arc splits balances
arc splits balances --json
```

### `arc splits ious`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_splits_ious`
- Who owes whom in the IOUs ledger the arc app (1.0.49+) keeps in the budget: one on-budget account (note tag `#iou:v1`) whose rows are what each person owes you (positive) and what you owe them (negative), with settle-ups and write-offs. Returns each person's balance, their open shares oldest first (payments go to the oldest), totals owed to you and by you, and saved groups. Matches the app's IOUs view: rows from shared arc Splits and balances carried into a Splits thread are left out, since those settle in Splits. Shared Splits threads themselves are sealed on arc's servers and not readable here.

```bash
arc splits ious
arc splits ious --person Sam --history --json
```

### `arc splits create`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_splits_create`
- Share a transaction with one or more people. Four modes: equal, percent, exact, shares. Records what each person owes without moving any money.

```bash
arc splits create --transaction <id> --people 'Sam,Kim' --mode equal --include-self
arc splits create --transaction <id> --people 'Sam,Kim' --mode percent --values '60,40'
```

### `arc splits settle`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_splits_settle`
- Mark one person's share as paid, optionally linking the repayment transaction so analytics can exclude it from income.

```bash
arc splits settle --gid ab12cd --person Sam
arc splits settle --gid ab12cd --person Sam --transaction <repayment-id>
```

### `arc splits reopen`

- mode: **write**
- risk: **write** · approval under Standard: **asks**
- mcp tool: `arc_splits_reopen`
- Flip a settled share back to open.

```bash
arc splits reopen --gid ab12cd --person Sam
```

### `arc splits remove`

- mode: **write**
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_splits_remove`
- Drop one person from a split, leaving everyone else in it.

```bash
arc splits remove --gid ab12cd --person Sam
```

### `arc splits delete`

- mode: **write** (advanced)
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_splits_delete`
- Delete an entire split group across every transaction carrying it. The transactions themselves are untouched.

```bash
arc splits delete --gid ab12cd
```

## Reconcile

Check a bank statement (CSV or JSON) against an account's transactions: what matches, what the ledger is missing, what the bank never saw, and where the amounts disagree. Uses the same matching as the arc app's statement import, so fuzzy merchant names, posting-date drift and FX estimates line up. Statement amounts are signed from the account holder's side (negative = money out).

### `arc reconcile statement`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_reconcile_statement`
- Compare a bank statement against an account. Each line comes back matched (exact, or a fuzzy merchant/date match), missing from the ledger, an amount mismatch, or ambiguous, and ledger rows in the statement's date range that no line explains come back as extra. Optionally checks the opening and closing balances. Changes nothing.

```bash
arc reconcile statement --account 'Chase Checking' --file ~/Downloads/may.csv
arc reconcile statement --account 'Amex' --file may.csv --invert --closing-balance -1243.18 --json
```

### `arc reconcile apply`

- mode: **write** (advanced)
- risk: **destructive** · approval under Standard: **asks · destructive**
- mcp tool: `arc_reconcile_apply`
- Apply a statement: import the lines the ledger is missing (cleared, with a deterministic imported_id so a re-run adds nothing) and mark matched transactions cleared. Amount mismatches and ambiguous matches are reported and left alone. Run `arc reconcile statement` first to see what it will do.

```bash
arc reconcile apply --account 'Chase Checking' --file ~/Downloads/may.csv
```

## Server

Server lifecycle. Managed Arc servers scale to zero, so one that has been idle must start before it can answer. Every other command absorbs this automatically; call `wake` when you would rather pay the wait up front.

### `arc server wake`

- mode: **read**
- risk: **read** · approval under Standard: **runs**
- mcp tool: `arc_server_wake`
- Start a sleeping server and wait until it answers. Managed Arc servers scale to zero, so the first call after an idle period pays a cold start. Every other tool absorbs this automatically — call this first when you would rather pay the wait in one cheap request than risk it landing on a slow one.

```bash
arc server wake
arc server wake --timeout 120 --json
```

## Agent

Agent Controls. On a machine paired with the arc app, every operation is checked against the permissions you set on your phone. These two tools let an agent see those permissions and finish a call that waited for your approval. They are never gated, and no tool can approve or deny anything — that takes your Face ID or Touch ID.

### `arc agent request-status`

- mode: **read**
- risk: **read** · approval under Standard: **never asks**
- mcp tool: `arc_agent_request_status`
- Finish a call that returned `pending_approval`. Waits up to `wait_seconds` for the user to decide, then runs the exact call they approved, once, and returns its result. Returns `pending_approval` again if they have not decided yet, or an error if they denied it or it expired.

```bash
arc agent request-status --request-id k57abc --wait-seconds 30
```

### `arc agent permissions`

- mode: **read**
- risk: **read** · approval under Standard: **never asks**
- mcp tool: `arc_agent_permissions`
- What this agent may do on this machine: for each operation group, whether reads, writes and deletes run, ask the user first, or are refused, plus any time-limited approvals in force. Call it before a batch of changes so you can tell the user what will need their approval.

```bash
arc agent permissions
arc agent permissions --json
```

## MCP Parity

Running `arc mcp` starts a stdio MCP server that registers one tool per entry above. Tool names follow `arc_<group>_<subcommand>` (hyphens become underscores). The same argument names, defaults, and validation rules apply on both surfaces.

<!-- END:ARC_OPERATIONS_SKILL -->
