// Copied word for word from the arc app (budgetarc utils/keptNames.ts, 19ff4ee19, for 1.0.76). Keep in step: don't edit
// here, copy the app's file again, with its tests (tests/app-kept-names.test.ts, tests/app-account-kind.test.ts).
// The CLI reads only `card` from it (codecs/debt-accounts.ts), as the app does outside its Transfers chart.
/**
 * What an account's name says it is for, in arc's nine languages: budgets made in Actual have no account types, and
 * money going to "Emergency Fund" or "Livret A" was only "moved". The Transfers chart (utils/transferFlows) reads all
 * of it. Everywhere else only `card` is read (accountMatch inferAccountType), so a name can make an account a card
 * debt when it is below zero, never a loan or an investment. arc's own classes, a tag and a chosen type come first.
 *
 * A name decides only when it can hardly mean anything else (lead, 23 Dec 2026). So no word that is also a bank
 * ("Crédit Agricole", "Caisse d'Épargne"), a shop ("Home Depot"), a person ("Isa"), a grant ("Bolsa Família"), a
 * receipt ("Belege") or a pass ("定期券"): only the phrase that settles it. When two readings fight ("Mortgage fund"),
 * it says nothing. Before adding a word, add what else it is to __tests__/keptNames175.test.ts.
 */
export type NamedKind = 'savings' | 'invested' | 'loan' | 'card';

/** Whole words, or the whole name; accents and case are gone by then. */
const words = (...lists: string[]) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${lists.join('|')})(?![\\p{L}\\p{N}])`, 'u');
const whole = (...lists: string[]) => new RegExp(`^(?:${lists.join('|')})$`, 'u');

/** Banks whose cards go by the bank's name and "platinum", "rewards", "credit". */
const NORTH_AMERICAN = 'chase|citi(?:bank)?|capital ?one|wells fargo|us bank|u\\.s\\. bank|bofa|bank of america|synchrony|rbc|bmo|cibc|scotiabank';
const BY_PRODUCT = `${NORTH_AMERICAN}|discover|usaa|pnc|truist|hdfc|icici|axis|sbi|kotak|rbl|idfc|indusind|anz|nab|westpac|commbank|dbs|ocbc|uob|emirates nbd|adcb|mashreq`;
/** Not by product: a British "Lloyds Platinum" or "Santander Cashback" is a current account. "HSBC Credit" is still the card. */
const ISSUERS = `${BY_PRODUCT}|barclays|hsbc|lloyds|natwest|halifax|santander|tesco|mbna|nationwide|paypal`;

/** "Credit card" said outright, and Amex, which is nothing else: "Bills credit card" and "Crypto.com credit card" are cards. */
const SAYS_CARD = [
  words(
    'credit cards?|creditcards?|amex|american express|kreditkarten?(?:konto)?|creditkaa?rt(?:en)?',
    // Without its "de", not before a bank's name: "Carte Crédit Agricole" is that bank's, whatever it is.
    'tarjetas? de credito|cartes? de credit|cart[ae] di credito|cart(?:ao|oes) de credito',
    'tarjetas? credito(?! agricola)|cartes? credit(?! (?:agricole|mutuel|lyonnais|cooperatif|du nord|foncier))|cart[ae] credito(?! (?:emiliano|cooperativo|agricole))|cart(?:ao|oes) credito(?! agricola)',
  ),
  /クレジットカード|クレカ|信用卡/u,
];

const KINDS: [NamedKind, RegExp[]][] = [
  ['savings', [
    words(
      'savings(?! banks?)|(?:regular|easy|easy access|online|bonus) saver|cash isa|lifetime isa|hysa|(?:emergency|rainy day|sinking|holiday|vacation|reserve) funds?|cash reserves?|nest egg|piggy bank|(?:fixed|term) deposits?|certificates? of deposit|premium bonds',
      'sparkonto|sparbuch|ersparnisse|tagesgeld(?:konto)?|festgeld(?:konto)?|notgroschen|rucklagen?|bauspar(?:vertrag|konto)',
      '(?<!cajas? de |cajas? )ahorros?|fondo de emergencias?|hucha|plazo fijo',
      'livret (?:a|jeune|epargne|developpement durable)|ldds|compte epargne|epargne logement|fonds d.urgence',
      'risparmi|conto risparmio|salvadanaio|fondo (?:di )?emergenza|conto deposito',
      'spaarrekening|spaargeld|spaarpot|noodfonds',
      'poupanca|(?:fundo|reserva) de emergencia|cofrinho',
    ),
    whole('(?:mon )?epargne', '储蓄'),
    /(?<!通常|普通)貯金|貯蓄|定期預金|緊急資金|储蓄[账帐]户|定期存款|应急基金|应急金|备用金/u,
  ]],
  ['invested', [
    words(
      'investments?|investing|brokerage|stocks and shares(?: isa)?|stock portfolio|401 ?\\(?k\\)?|403 ?\\(?b\\)?|(?:roth|traditional|rollover|sep) ira|(?:workplace|private|state) pension|pension (?:fund|pot|plan)|retirement (?:account|fund|savings)|superannuation|sipp|rrsp|index funds?|mutual funds?|etfs?|crypto|cryptocurrency|bitcoin|529 (?:plan|college)',
      'aktiendepot|wertpapierdepot|wertpapiere|aktien|altersvorsorge',
      'inversion(?:es)?|fondos? de inversion|fondos? mutuos?|fondos? indexados?|plan de pensiones',
      'assurance[ -]vie|investissements?|compte[ -]titres|plan epargne retraite|fonds communs? de placement',
      'investimenti|fondo pensione|fondi comuni',
      'beleggen|beleggingen|beleggingsrekening',
      'investimentos?|carteira de acoes|fundos? mutuos?|previdencia privada|tesouro direto',
    ),
    whole('depot', 'pensions?', 'retirement', 'pensioen'),
    /投資|証券口座|投资|证券[账帐]户|股票|(?<!应急)基金/u,
  ]],
  ['loan', [
    words(
      'loans?(?! to)|mortgages?(?! offset)',
      'autokredit|ratenkredit|hypothek|darlehen|baufinanzierung',
      'prestamos?|hipoteca',
      'pret (?:immobilier|auto|etudiant|personnel|conso)|credit immobilier|emprunts?',
      '(?<!fondos? |fundos? )mutuo|prestito',
      'lening(?:en)?|hypotheek',
      'emprestimos?|financiamento imobiliario',
    ),
    /ローン|贷款|房贷|车贷/u,
  ]],
  ['card', [
    words(
      'visa (?:gold|platinum|infinite|signature)|(?:platinum|signature|infinite|rewards|cashback|freedom|venture) (?:visa|master ?card|rupay)|rupay platinum|platinum card|world elite',
      'chase (?:sapphire|freedom)|sapphire (?:preferred|pref|reserve)|freedom (?:unlimited|flex)|quicksilver|capital ?one (?:venture|savor)|venture ?(?:x|one)|savor ?one|altitude reserve|(?:customized|unlimited) cash rewards|discover it|credit one|sbi card|barclaycard',
      // A bank that issues credit cards and one of its cards: "Citi Platinum", "BofA Travel Rewards", "Axis Signature".
      `(?:${BY_PRODUCT}|amazon)(?: bank)?(?: (?:prime|premium|cash|travel|bonus))? (?:platinum|rewards|signature|cashback)`,
      // In North America an account called by its network is the credit card; a debit card is on "Checking".
      `(?:${NORTH_AMERICAN}|amazon|costco|target)(?: bank)? (?:visa|master ?card|card)`,
      // Owed as a card is, a little at a time.
      '(?:home equity )?lines? of credit|credit lines?',
    ),
    /^(?:visa(?: card)?|discover(?: card)?|sapphire|savor)[^\p{L}\p{N}]*(?:x{0,4}\d{4})?$/u,
  ]],
];

/**
 * A name that ends in "credit": "HDFC Millennia Credit" (arc's own names for new cards leave "card" out), "Chase
 * Credit". Only alone, after a bank that issues cards, or with a card's four digits (a year is none): the rest is a lender, a
 * shop or the taxman ("Federal Credit", "Uber credit", "Tax credit 2024"). Never the French word, which is a loan.
 */
/** "PayPal store credit", "HSBC tax credit": what is owed to the person, after a bank's name and with digits too. */
const OWED_TO_YOU = '(?<!(?:store|gift|tax|travel|universal|rent) )';
const ENDS_IN_CREDIT = new RegExp(`(?<![\\p{L}\\p{N}])(?:(?:^|^my )credit[^\\p{L}\\p{N}]*|(?:${ISSUERS})(?![\\p{L}\\p{N}]).* ${OWED_TO_YOU}credit[^\\p{L}\\p{N}]*(?:x{0,4}\\d{4})?|${OWED_TO_YOU}credit[^\\p{L}\\p{N}]*x{0,4}(?!(?:19|20)\\d\\d)\\d{4})[^\\p{L}\\p{N}]*$`, 'u');
const FRENCH = /cr(?:é|e\u0301)dit/iu;

/** Accounts money is spent from. As sure as the rest, so "Savings and checking" is two readings. */
const SPENT_FROM = [
  words('checking|chequing|current account|debit|prepaid|girokonto|cuenta corriente|compte courant|conto corrente|betaalrekening|conta corrente'),
  /普通預金|普通口座|通常貯金|普通貯金|活期/u,
];
/** Money set by for a loan or a card, or what they are paid from, is neither: "Mortgage fund", "Credit card payoff", "Bills & Mortgage". */
const SET_BY = [words('funds?|offset|payoff|repayment|fondos?|fundos?|fonds|rucklagen?'), /引落|返済用|还款/u];
/** What is paid from it, or on it: "Bills & Mortgage" is where the loan is paid from, "Bills credit card" is the card. */
const BILLS = [words('bills?|rechnungen|facturas|factures|bollette|contas')];
/** "Crypto card": what is spent, not what is kept. */
const A_CARD = [words('cards?|karte|tarjeta|carte|carta|kaart|cartao'), /カード|卡/u];
/** Names of everyday accounts that say what for, not what kind: they decide nothing, and there is nothing to ask about them. */
const PLAIN = [
  words(
    'cash|wallet|joint|bills?|household|salary|payroll|wages|shared|spending|everyday|daily|main|groceries|current',
    'giro|gehalt(?:skonto)?|haushalt(?:skonto|skasse)?|gemeinschaftskonto|bargeld|geldborse|hauptkonto',
    'nomina|comun|conjunta|efectivo|gastos|hogar|cartera',
    'commun|joint|courant|especes|factures|salaire|quotidien|foyer',
    'cointestato|contanti|stipendio|bollette|spese|famiglia',
    'gezamenlijke?|huishouden|huishoudgeld|contant|salaris|lopende',
    'conjunta|salario|dinheiro|contas|despesas|carteira',
  ),
  /現金|生活費|給与|家計|共同|现金|工资|日常|家用|联名/u,
];

const hit = (tests: readonly RegExp[], name: string) => tests.some((test) => test.test(name));
const kindsIn = (name: string | null | undefined, plain: string): NamedKind[] => KINDS
  .filter(([kind, tests]) => hit(tests, plain) || (kind === 'card' && (hit(SAYS_CARD, plain) || (ENDS_IN_CREDIT.test(plain) && !FRENCH.test(name ?? ''))))).map(([kind]) => kind);
function plainOf(name: string | null | undefined): string {
  // Marks off the Latin letters only: Japanese ones are part of the letter.
  return (name ?? '').normalize('NFKC').normalize('NFD').replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1').normalize('NFC')
    .toLowerCase().replace(/&/g, ' and ').replace(/\s+/g, ' ').trim();
}

/** Null when nothing in it is sure, or when it says two things. */
export function kindByName(name: string | null | undefined): NamedKind | null {
  const plain = plainOf(name);
  const found = kindsIn(name, plain);
  if (hit(SPENT_FROM, plain)) return null;
  // Said outright: only a loan, savings or money set by for it takes that back.
  if (hit(SAYS_CARD, plain)) return found.includes('loan') || found.includes('savings') || hit(SET_BY, plain) ? null : 'card';
  // Both are put away: "Retirement savings" is no fight.
  const said = found.includes('invested') ? found.filter((kind) => kind !== 'savings') : found;
  if ((said[0] === 'loan' || said[0] === 'card') && (hit(SET_BY, plain) || hit(BILLS, plain))) return null;
  if (said[0] === 'invested' && hit(A_CARD, plain)) return null;
  return said.length === 1 ? said[0] : null;
}

/** An everyday account by its name: the chart doesn't say it can't tell. */
export function saysEveryday(name: string | null | undefined): boolean {
  const plain = plainOf(name);
  return (hit(SPENT_FROM, plain) || hit(PLAIN, plain)) && !kindsIn(name, plain).length;
}
