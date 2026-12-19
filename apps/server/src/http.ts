import type { BoardCopy } from './board.ts';
import type { Provider, Vendor } from '@ai-assist/router';
import type { FastifyRequest } from 'fastify';
import type { Db, Sql } from './db/index.ts';
import type { actions, messages, users } from './db/schema.ts';
import type { Env } from './env.ts';
import type { createTrello } from './connectors.ts';
import type { GoogleClient } from './google.ts';
import type { ActionKind, ActionPayload, SkillPayload, ToolPayload } from './actions.ts';
import type { ClientTool, ToolAnswer } from '@ai-assist/router';
import type { McpClient } from './mcp.ts';
import type { ApnsSender } from './apns.ts';
import type { PushMessage, PushSender } from './push.ts';
import type { SpeechProvider } from './voice.ts';
import type { Embedder } from './embed.ts';

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export type UserRow = typeof users.$inferSelect;

/** The only way anything is changed outside this server. Set up by the connections module, which holds the keys. */
export interface Writer {
  /** The actions the owner has given permission for, and the Trello boards a card can go to. */
  allowed(userId: string): Promise<{ kinds: ActionKind[]; boards: string[]; /** Things to tell her about permissions she lacks. */ more?: string[] }>;
  /** Where an action would go, worked out before the owner is asked. Throws a SourceError when it cannot be placed. */
  place(userId: string, kind: ActionKind, payload: ActionPayload): Promise<{ target: string; targetId: string | null }>;
  /** Does it. Called only from the confirm route. */
  run(userId: string, kind: ActionKind, payload: ActionPayload, targetId: string | null, timezone: string): Promise<{ url: string | null }>;
}

/** The outside tools she has for one reply, already narrowed to what the owner allowed. */
export interface ReplyTools {
  tools: ClientTool[];
  /** What she is told about them. */
  prompt: string;
  /** Runs a read tool; records a tool that changes something as a proposal instead of running it. Never throws. */
  onTool(call: { name: string; input: unknown }): Promise<ToolAnswer>;
  /** The change she asked for, if any, to be put in front of the owner. */
  proposed(): ToolPayload | null;
  /** Whether that change is one the tool's server marks as destroying something. True when it does not say. */
  proposedDestructive(): boolean;
  /** Every call, in order, for the ledger. */
  log(): { server: string; tool: string; ran: boolean }[];
  /** True once a tool has run on a server the owner marked private, so the reply holds what it returned. */
  privateUsed(): boolean;
}

/** Outside (MCP) tools. Set up by the MCP module. */
export interface Tools {
  /** Null when no tool is switched on, or none may be used in this reply. */
  forReply(userId: string, opts: { privateIncluded: boolean; onStep?: (step: { server: string; tool: string; asks: boolean }) => void; maxCalls?: number; /** Tools, as server__tool, the owner said need no asking: still put on a card, but run as the reply ends. */ noAsk?: ReadonlySet<string> }): Promise<ReplyTools | null>;
  /** One line per server with a tool switched on, naming its tools: "travel: search_flights, search_hotels". For routing. Never throws. */
  summary(userId: string): Promise<string[]>;
  /** Runs a confirmed change. Called only from the confirm route. Throws a SourceError when it cannot or the tool reports failure. */
  run(userId: string, payload: ToolPayload): Promise<{ text: string }>;
}

/** The owner's skills for one reply. */
export interface ReplySkills {
  /** A skill the owner named with "/name", and their message without that command. */
  forced: { skill: { name: string; description: string; body: string }; rest: string } | null;
  /** The tools for this reply: loading a skill when there are any, and saving one when that is allowed. */
  tools: ClientTool[];
  /** What she is told: each skill's name and when to use it. */
  prompt: string;
  /** Answers a call to the load tool. Null when the call is for some other tool. */
  onTool(call: { name: string; input: unknown }): Promise<ToolAnswer | null>;
  /** A skill she asked to save, to be put in front of the owner. */
  proposed(): SkillPayload | null;
  /** The skills used in this reply, in order, for the ledger. */
  used(): string[];
}

/** Skills. Set up by the skills module. */
export interface Skills {
  /** `canSave` is false in a reply that reads the web or that nobody is present for. Null when there is nothing to offer. */
  forReply(userId: string, text: string, opts: { canSave: boolean; onStep?: (name: string) => void }): Promise<ReplySkills | null>;
  /** Saves a confirmed skill, replacing one of the same name. Called only from the confirm route. */
  save(userId: string, payload: SkillPayload): Promise<{ text: string }>;
  /** Whether the owner already has a skill of this name, so the card can say it will be replaced. */
  exists(userId: string, name: string): Promise<boolean>;
}

/** Her task list for one reply. */
export interface ReplyTasks {
  /** Saving and changing a task, when that is allowed in this reply. */
  tools: ClientTool[];
  /** The open tasks and how the list is used. */
  prompt: string;
  /** Answers a call to a task tool, changing the list at once. Null when the call is for some other tool. */
  onTool(call: { name: string; input: unknown }): Promise<ToolAnswer | null>;
  /** The task tools that changed something in this reply, in order, for the ledger. */
  used(): string[];
}

/** Tasks. Set up by the tasks module. */
export interface Tasks {
  /**
   * `canChange` is false in a reply that reads the web or that nobody is present for. `privateOk`: the owner allowed
   * private things for this message. `inHistory`: the messages already in front of the model; `messageId`: the one being answered.
   */
  forReply(userId: string, opts: { zone: string; canChange: boolean; privateOk: boolean; inHistory: ReadonlySet<string>; messageId: string | null; remindersOn: boolean; kind?: 'brief' | 'review'; onStep?: (tool: string) => void }): Promise<ReplyTasks>;
  /** The reminders whose time has come for this owner, soonest first. */
  due(userId: string, now: Date, zone: string): Promise<{ kind: 'due'; title: string; text: string; dedupeKey: string; taskId: string }[]>;
  /** Answers a reminder: finished, or put off. False when the task is gone or no longer open. */
  answer(userId: string, taskId: string, answer: 'done' | 'hour' | 'tomorrow', zone: string): Promise<boolean>;
}

/** The owner's own board. Set up by the board module. The same shape as the task list's part of a reply. */
export interface Boards {
  /** Makes a board from one read elsewhere (Trello). A string back is why it was not made. */
  copyIn(userId: string, name: string, copy: BoardCopy): Promise<{ lists: number; cards: number } | string>;
  forReply(userId: string, opts: { zone: string; canChange: boolean; privateOk: boolean; inHistory: ReadonlySet<string>; messageId: string | null; onStep?: (tool: string) => void }): Promise<ReplyTasks>;
}

/** One reply being read aloud as it is written. */
export interface ReplySpeech {
  /** More of the reply has reached the screen. */
  push(delta: string): void;
  /** The reply is complete. */
  end(): void;
}
export interface Aloud {
  /** Null when she cannot speak right now: no voice set up or chosen, or the month's budget is spent. `tell` announces each stretch by its id. */
  forReply(user: UserRow, tell: (part: { seq: number; id: string }) => void, signal: AbortSignal): Promise<ReplySpeech | null>;
}

/** One errand being worked on, as the chat route sees it. */
export interface ErrandRun {
  conversationId: string;
  /** The owner's message that asked for it: the one to answer. */
  requestMessageId: string;
  /** Aborted when the owner stops it or its time is up. */
  signal: AbortSignal;
  /** Settles whether it reads the web, once that is decided. */
  began(web: boolean): void;
  /** Records one thing she did, for the owner to watch. */
  step(text: string): void;
}

export interface Errands {
  /** Hands a run to the chat route. Null unless the runner started exactly this errand for this owner and is waiting. */
  claim(errandId: string, userId: string): ErrandRun | null;
  /** Puts an offer on a reply: nothing runs until the owner accepts it. */
  offer(input: { userId: string; conversationId: string; requestMessageId: string; messageId: string; webAsked: boolean | null }): Promise<void>;
  /** Starts one as if the owner had sent it off: their message, her note that she is working on it, and the errand. */
  start(userId: string, input: { text: string; conversationId?: string | null; web?: boolean | null; routineId?: string; fileIds?: string[] }): Promise<{ conversationId: string; asked: typeof messages.$inferSelect; said: typeof messages.$inferSelect }>;
}

/** Carrying out what she proposed. Set up by the actions module; nothing else changes anything outside this server. */
export interface Doer {
  /** Runs a proposed action and returns it as it ended, done or failed. Null when it was no longer waiting. Never throws. */
  run(user: UserRow, row: typeof actions.$inferSelect, under?: { allowanceId: string }): Promise<typeof actions.$inferSelect | null>;
  /** The owner's standing permissions still in force, as "kind|scope" to the permission's id. */
  standing(userId: string): Promise<Map<string, string>>;
}

/** What every route module gets. */
/** What became of one notification. `problems` has one line, in plain words, for each different reason a phone did not take it. */
export interface Delivery {
  browsers: number;
  phones: number;
  problems: string[];
}

export interface Ctx {
  db: Db;
  sql: Sql;
  env: Env;
  /** Null when no model is configured (no API key and not in mock mode). */
  provider: Provider | null;
  /** The vendors whose models can be chosen: the ones this server has a key for. */
  vendors: Vendor[];
  /** The models on the owner's own hardware that can be chosen, as "ollama/<name>". Empty without a local server. */
  localModels: () => Promise<string[]>;
  /** Null when search by meaning is not set up (no OPENAI_API_KEY). Recall is then by keyword alone. */
  embedder: Embedder | null;
  /** Null when voice is not set up. */
  speech: SpeechProvider | null;
  /** Reads a reply aloud while it is written. Null until the voice module has started. */
  aloud: Aloud | null;
  /** Replaces the real Trello client. Tests only. */
  trelloFactory?: typeof createTrello;
  /** Null when no Google OAuth client is configured. */
  google: GoogleClient | null;
  /** Null until the connections module has started. */
  writer: Writer | null;
  /** Null when no MCP server is named in the environment. */
  mcp: McpClient | null;
  /** Null until the MCP module has started, or when there is no server. */
  tools: Tools | null;
  skills: Skills | null;
  /** Null until the tasks module has started. */
  tasks: Tasks | null;
  /** Null until the board module has started. */
  board: Boards | null;
  /** Null until the errands module has started. */
  errands: Errands | null;
  doer: Doer | null;
  push: PushSender;
  /** Null when push to phones is not set up (no Apple key in the settings). */
  apns: ApnsSender | null;
  /** Sends a notification to every browser and phone the owner subscribed. Never throws; returns how many accepted it. */
  notify(userId: string, message: PushMessage): Promise<number>;
  /** The same send, with what became of it: how many browsers and phones took it, and why each phone that did not. */
  deliver(userId: string, message: PushMessage): Promise<Delivery>;
  requireUser(req: FastifyRequest): Promise<UserRow>;
}
