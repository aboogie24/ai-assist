// Routing policy: which model handles which class of task, what it costs, and how the monthly budget bends that.

export type TaskClass = 'deep' | 'general' | 'quick';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ModelChoice {
  model: string;
  effort: Effort;
}

export interface RouteConfig {
  models: Record<TaskClass, ModelChoice>;
  monthlyBudgetUsd: number;
}

export const DEFAULT_MODELS: Record<TaskClass, ModelChoice> = {
  // Hard, multi-step work.
  deep: { model: 'claude-fable-5-2', effort: 'high' },
  // Everyday conversation and drafting.
  general: { model: 'claude-sonnet-5-5', effort: 'medium' },
  // Tagging, classification, memory extraction.
  quick: { model: 'claude-haiku-5-5', effort: 'low' },
};

/** USD per million tokens. Used for the local spend ledger, not for billing. */
export const PRICES: Record<string, { input: number; output: number }> = {
  'claude-fable-5-2': { input: 8, output: 40 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  // OpenAI, for prompts up to 272,000 tokens (longer ones cost more and the ledger undercounts them).
  'gpt-6.3-astra': { input: 8, output: 40 },
  'gpt-6.2-sol': { input: 2, output: 10 },
  'gpt-6.1-terra': { input: 1, output: 5 },
  'gpt-6-luna': { input: 0.1, output: 0.5 },
  // Google. Thinking is billed as output. gemini-3.8-flash is at its price from 1 January 2027.
  'gemini-4-carbon': { input: 4, output: 20 },
  'gemini-4-neon': { input: 3, output: 15 },
  'gemini-helium': { input: 1.5, output: 7.5 },
  'gemini-3.8-flash': { input: 1.5, output: 7.5 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  // Embeddings (OpenAI), used for search by meaning. No output tokens.
  'text-embedding-3-small': { input: 0.02, output: 0 },
  'text-embedding-3-large': { input: 0.13, output: 0 },
};

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** Web searches the provider ran for this call. They are billed per search, on top of tokens. */
  webSearches?: number;
}

/** USD per web search. Reading a page costs only the tokens of what was read. An estimate for the local ledger. */
export const WEB_SEARCH_USD = 0.01;

/** Estimated cost of one call. Unknown models cost 0 here; the ledger still records their tokens. */
export function costUsd(model: string, usage: Usage): number {
  const price = PRICES[model];
  const searches = (usage.webSearches ?? 0) * WEB_SEARCH_USD;
  if (!price) return searches;
  return (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000 + searches;
}

export interface Decision {
  taskClass: TaskClass;
  /** Set when the budget moved the task to a cheaper class. */
  downgradedFrom?: TaskClass;
  reason?: string;
}

/**
 * Budget rules from PLAN.md:
 * - at 80% of the monthly cap, deep work drops to general unless the user forced it;
 * - at 100%, only quick calls run until the cap is raised or the month rolls over.
 */
export function decide(input: {
  wanted: TaskClass;
  forced: boolean;
  spentUsd: number;
  monthlyBudgetUsd: number;
}): Decision {
  const { wanted, forced, spentUsd, monthlyBudgetUsd } = input;
  if (monthlyBudgetUsd > 0 && spentUsd >= monthlyBudgetUsd) {
    return wanted === 'quick'
      ? { taskClass: 'quick' }
      : { taskClass: 'quick', downgradedFrom: wanted, reason: 'The monthly model budget is used up, so only the small model is running.' };
  }
  if (monthlyBudgetUsd > 0 && spentUsd >= monthlyBudgetUsd * 0.8 && wanted === 'deep' && !forced) {
    return { taskClass: 'general', downgradedFrom: 'deep', reason: 'Over 80% of the monthly model budget is used, so deep work is on the general model unless you force it.' };
  }
  return { taskClass: wanted };
}

const NEXT_UP: Record<TaskClass, TaskClass | null> = { quick: 'general', general: 'deep', deep: null };

/**
 * Whether a reply that has started on one class may be handed to the next one up, and which.
 * Not when the owner chose the class themselves, not twice in one reply, and never past what the budget
 * would have allowed at the start: the same rules as `decide`, asked about the higher class.
 */
export function stepUp(input: { from: TaskClass; forced: boolean; already: boolean; spentUsd: number; monthlyBudgetUsd: number }): TaskClass | null {
  if (input.forced || input.already) return null;
  const to = NEXT_UP[input.from];
  if (!to) return null;
  const allowed = decide({ wanted: to, forced: false, spentUsd: input.spentUsd, monthlyBudgetUsd: input.monthlyBudgetUsd });
  return allowed.taskClass === to ? to : null;
}

/**
 * What kind of work a reply is, on top of how hard it is. Each kind can be given its own model per class;
 * a kind with none uses the class's usual model, so with nothing configured routing is exactly as before.
 * - "private": the reply carries private memories or items. Decided by the server, never by a model.
 * - "pictures": the message came with images. Decided by the server.
 * - "code", "writing": what the router model made of the message.
 */
export const TASK_KINDS = ['private', 'pictures', 'code', 'writing', 'other'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
export type RouteTable = Partial<Record<TaskKind, Partial<Record<TaskClass, ModelChoice>>>>;

/**
 * One kind per reply. Private comes first, so that a model chosen for private things is never passed over
 * because the same message also has a picture or some code in it; then pictures, since not every model reads them.
 */
export function pickKind(input: { said?: TaskKind | null; pictures: boolean; private: boolean }): TaskKind {
  if (input.private) return 'private';
  if (input.pictures) return 'pictures';
  return input.said === 'code' || input.said === 'writing' ? input.said : 'other';
}

/** The model for a kind of work at a class: the kind's own if it has one, else the class's usual model. */
export function route(models: Record<TaskClass, ModelChoice>, table: RouteTable, kind: TaskKind, taskClass: TaskClass): ModelChoice {
  return table[kind]?.[taskClass] ?? models[taskClass];
}

const EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * The routing table from settings named MODEL_<KIND>_<CLASS>, with an optional MODEL_<KIND>_<CLASS>_EFFORT
 * (MODEL_CODE_DEEP, MODEL_PRIVATE_GENERAL_EFFORT). "other" has no settings of its own: it is the class's usual model.
 */
export function routeTable(settings: Record<string, string | undefined>, models: Record<TaskClass, ModelChoice>): RouteTable {
  const table: RouteTable = {};
  for (const kind of TASK_KINDS) {
    if (kind === 'other') continue;
    for (const taskClass of ['deep', 'general', 'quick'] as const) {
      const key = `MODEL_${kind.toUpperCase()}_${taskClass.toUpperCase()}`;
      const model = settings[key]?.trim();
      if (!model) continue;
      const effort = settings[`${key}_EFFORT`]?.trim();
      (table[kind] ??= {})[taskClass] = { model, effort: effort && EFFORTS.includes(effort) ? (effort as Effort) : models[taskClass].effort };
    }
  }
  return table;
}

/** The owner's own choices, made in the app: a model for a class, or for a kind of work at a class. */
export interface ModelChoices {
  classes?: Partial<Record<TaskClass, ModelChoice>>;
  kinds?: RouteTable;
}

/** "local" is a model on the owner's own hardware (an Ollama server): nothing sent to it leaves for a cloud service. */
export type Vendor = 'anthropic' | 'openai' | 'google' | 'local';
export const VENDOR_NAMES: Record<Vendor, string> = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', local: 'local model' };

/** Whose model this is, from its name. A name in no known shape is null and is sent to Anthropic, as before. */
export function vendorOf(model: string): Vendor | null {
  if (/^claude-/.test(model)) return 'anthropic';
  if (/^(gpt-|chatgpt-|o\d)/.test(model)) return 'openai';
  if (/^gemini-/.test(model)) return 'google';
  if (/^ollama\//.test(model)) return 'local';
  return null;
}

/** The models a reply can be given in the app: the ones this server knows the price of, from vendors it has a key for. */
export function chatModels(vendors: readonly Vendor[]): string[] {
  return Object.keys(PRICES).filter((m) => !/embedding/.test(m) && vendors.includes(vendorOf(m) as Vendor));
}

/** The Claude models alone. */
export const CHAT_MODELS: string[] = chatModels(['anthropic']);

/** The server's Claude model for a class: its own setting when that is a Claude model, else the built-in one. */
export function homeModel(server: Record<TaskClass, ModelChoice>, taskClass: TaskClass): ModelChoice {
  return vendorOf(server[taskClass].model) === 'anthropic' ? server[taskClass] : DEFAULT_MODELS[taskClass];
}

/**
 * The model that does the work, after two rules that keep things where the owner expects them:
 * - a reply that reads the web is run by Claude, because the searches and page reads are Anthropic's and listed as such;
 * - a reply that carries private things goes to another vendor only when a model was named for private things at
 *   that class. Choosing another vendor's model as the usual one does not by itself send private things there.
 * A local model is the owner's own machine, so private things may go to it freely; it cannot read the web.
 */
export function settle(inUse: { models: Record<TaskClass, ModelChoice>; routes: RouteTable }, server: Record<TaskClass, ModelChoice>, kind: TaskKind, taskClass: TaskClass, opts: { web?: boolean } = {}): ModelChoice {
  const picked = route(inUse.models, inUse.routes, kind, taskClass);
  const vendor = vendorOf(picked.model);
  if (vendor === null || vendor === 'anthropic') return picked;
  if (opts.web) return homeModel(server, taskClass);
  if (vendor === 'local') return picked;
  if (kind === 'private' && !inUse.routes.private?.[taskClass]) return homeModel(server, taskClass);
  return picked;
}

/** What is in force: the owner's choices laid over the server's settings, class by class and kind by kind. */
export function inForce(models: Record<TaskClass, ModelChoice>, table: RouteTable, chosen: ModelChoices | null | undefined): { models: Record<TaskClass, ModelChoice>; routes: RouteTable } {
  const routes: RouteTable = {};
  for (const kind of TASK_KINDS) {
    const merged = { ...table[kind], ...chosen?.kinds?.[kind] };
    if (kind !== 'other' && Object.keys(merged).length) routes[kind] = merged;
  }
  return { models: { ...models, ...chosen?.classes }, routes };
}

/**
 * The owner's choices as sent by the app, kept only where they name a class, a kind and a model that exist.
 * Returns null when anything in them is not allowed, so a bad save changes nothing.
 */
export function readChoices(input: unknown, allowed: readonly string[]): ModelChoices | null {
  const classes = ['deep', 'general', 'quick'] as const;
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const choice = (v: unknown): ModelChoice | null => (isObject(v) && typeof v.model === 'string' && allowed.includes(v.model) && typeof v.effort === 'string' && EFFORTS.includes(v.effort) ? { model: v.model, effort: v.effort as Effort } : null);
  const row = (v: unknown): Partial<Record<TaskClass, ModelChoice>> | null => {
    if (v === undefined) return {};
    if (!isObject(v)) return null;
    const out: Partial<Record<TaskClass, ModelChoice>> = {};
    for (const [key, value] of Object.entries(v)) {
      const picked = choice(value);
      if (!classes.includes(key as TaskClass) || !picked) return null;
      out[key as TaskClass] = picked;
    }
    return out;
  };
  if (!isObject(input)) return null;
  const top = row(input.classes);
  if (!top) return null;
  const kinds: RouteTable = {};
  if (input.kinds !== undefined) {
    if (!isObject(input.kinds)) return null;
    for (const [kind, value] of Object.entries(input.kinds)) {
      const picked = row(value);
      if (kind === 'other' || !TASK_KINDS.includes(kind as TaskKind) || !picked) return null;
      if (Object.keys(picked).length) kinds[kind as TaskKind] = picked;
    }
  }
  return { classes: top, kinds };
}

/**
 * The model that reads a finished reply to learn from it. What a local model answered stays on the owner's
 * machine: the same local model reads it (or the one named for private things at quick), never a cloud one.
 * Otherwise it is the quick model, except that after a reply that carried private things it is Claude's.
 */
export function readerFor(inUse: { models: Record<TaskClass, ModelChoice>; routes: RouteTable }, server: Record<TaskClass, ModelChoice>, kind: TaskKind, answered: string): ModelChoice {
  const quick = inUse.models.quick;
  if (vendorOf(answered) === 'local') {
    const named = inUse.routes.private?.quick;
    if (named && vendorOf(named.model) === 'local') return named;
    return vendorOf(quick.model) === 'local' ? quick : { model: answered, effort: 'low' };
  }
  const vendor = vendorOf(quick.model) ?? 'anthropic';
  return kind === 'private' && vendor !== 'anthropic' && vendor !== 'local' ? homeModel(server, 'quick') : quick;
}
