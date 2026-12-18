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
