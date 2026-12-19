import { DEFAULT_MODELS, routeTable, type Effort, type ModelChoice, type TaskClass } from '@ai-assist/router';

const choice = (cls: TaskClass): ModelChoice => {
  const key = cls.toUpperCase();
  return {
    model: process.env[`MODEL_${key}`] || DEFAULT_MODELS[cls].model,
    effort: (process.env[`MODEL_${key}_EFFORT`] as Effort | undefined) || DEFAULT_MODELS[cls].effort,
  };
};

const models = { deep: choice('deep'), general: choice('general'), quick: choice('quick') } satisfies Record<TaskClass, ModelChoice>;

// Defaults match the Postgres container in compose.yaml (published on localhost:5433).
export const env = {
  port: Number(process.env.PORT ?? 4000),
  host: process.env.HOST ?? '0.0.0.0',
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://nefertiti:nefertiti-dev@localhost:5433/nefertiti',
  // How many proxies stand between the internet and this server that add the caller's address (X-Forwarded-For).
  // The web app in front counts as one. Behind your HTTPS proxy plus the web app, that is 1 for the proxy's entry to be believed.
  trustProxyHops: Number(process.env.TRUST_PROXY_HOPS ?? 1),
  // If set, claiming a server that has no owner needs this code. Set it whenever a fresh server is reachable by others.
  setupToken: process.env.SETUP_TOKEN || '',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  sessionDays: Number(process.env.SESSION_DAYS ?? 30),
  // Set by the build workflow to the release this image was built as. A local build has none.
  version: process.env.APP_VERSION || 'dev',
  // Where uploaded files are kept. In Docker this is a named volume.
  filesDir: process.env.FILES_DIR ?? './data/files',
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB ?? 25),

  // "anthropic" (needs ANTHROPIC_API_KEY) or "mock" (canned replies, no key, no spend).
  modelProvider: process.env.MODEL_PROVIDER || 'anthropic',
  hasAnthropicKey: Boolean(process.env.ANTHROPIC_API_KEY),
  // Other vendors' models for replies. Each is used only for a model of its own that is chosen under Me or named in
  // a MODEL_* setting. OpenAI shares OPENAI_API_KEY with search by meaning; OPENAI_CHAT=off keeps it to that alone.
  openAiChat: (process.env.OPENAI_CHAT || 'on') !== 'off',
  geminiKey: process.env.GEMINI_API_KEY || '',
  // A local model server (Ollama), e.g. http://localhost:11434. Its models are offered under Me as "ollama/<name>".
  // OLLAMA_MODELS limits the offer to a list (comma-separated); left out, every model the server has is offered.
  ollamaUrl: (process.env.OLLAMA_URL || '').trim(),
  ollamaModels: (process.env.OLLAMA_MODELS || '').split(',').map((m) => m.trim()).filter(Boolean),
  // Tokens of conversation a local model is given room for. More needs more memory on that machine.
  ollamaContext: Number(process.env.OLLAMA_CONTEXT ?? 16384),
  models,
  /** Models for particular kinds of work (MODEL_CODE_DEEP and the like). Empty unless set: every kind then uses `models`. */
  routes: routeTable(process.env, models),
  // Search by meaning: "openai" (needs OPENAI_API_KEY) or "mock" (testing). Without a key it is off and recall is
  // by keyword. Only normal memories, normal items and the message being answered are ever sent to it.
  embeddingsProvider: process.env.EMBEDDINGS_PROVIDER || 'openai',
  openAiKey: process.env.OPENAI_API_KEY || '',
  embeddingsModel: process.env.EMBEDDINGS_MODEL || 'text-embedding-3-small',
  openAiBaseUrl: process.env.OPENAI_BASE_URL || '',
  // Voice: "elevenlabs" (needs ELEVENLABS_API_KEY) or "mock" (canned transcript and a tone, no key, no spend).
  speechProvider: process.env.SPEECH_PROVIDER || 'elevenlabs',
  elevenLabsKey: process.env.ELEVENLABS_API_KEY || '',
  // Used until a voice is chosen under Me.
  voiceId: process.env.ELEVENLABS_VOICE_ID || null,
  sttModel: process.env.ELEVENLABS_STT_MODEL || 'scribe_v3',
  ttsModel: process.env.ELEVENLABS_TTS_MODEL || 'eleven_v4',
  // Connectors. The vault is a folder mounted read-only into the server; empty means none.
  vaultDir: process.env.OBSIDIAN_VAULT_DIR || '',
  // Encrypts connector tokens in the database. If unset, a key is made once and kept in FILES_DIR.
  // "mock" swaps Trello for a pretend account with two boards (testing only).
  trelloMode: process.env.TRELLO_MODE || 'live',
  // Optional: connect Trello from here instead of pasting the key and token under Me. Both must be set.
  trelloApiKey: (process.env.TRELLO_API_KEY || '').trim(),
  trelloToken: (process.env.TRELLO_TOKEN || '').trim(),
  // Google Calendar and Gmail use your own OAuth client. "mock" swaps in a pretend account (testing only).
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  googleRedirectUrl: process.env.GOOGLE_REDIRECT_URL || 'http://localhost:3000/api/connectors/google/callback',
  googleMode: process.env.GOOGLE_MODE || 'live',
  secretsKey: process.env.SECRETS_KEY || '',
  // Backups. Off unless both a folder and a passphrase are set: nothing is ever written unencrypted.
  backupDir: process.env.BACKUP_DIR || '',
  backupPassphrase: process.env.BACKUP_PASSPHRASE || '',
  // The owner's local time for the nightly backup, and how many to keep.
  backupAt: process.env.BACKUP_AT || '03:00',
  backupKeep: Number(process.env.BACKUP_KEEP ?? 14),
  // Web Push: "live" sends to the browser's relay, "mock" only logs (testing).
  pushMode: process.env.PUSH_MODE || 'live',
  // Who the relays may contact about this server's pushes. Required by the protocol; set it to an address you read if you like.
  pushSubject: process.env.PUSH_SUBJECT || 'mailto:admin@example.com',
  // Push to the owner's iPhone, sent straight to Apple. Off unless the key, its id and the team id are all set.
  // The key is the .p8 file from the Apple developer account, as its text or the whole file in base64.
  apnsKey: process.env.APNS_KEY || '',
  apnsKeyId: process.env.APNS_KEY_ID || '',
  apnsTeamId: process.env.APNS_TEAM_ID || '',
  // The phone app's bundle identifier.
  apnsTopic: process.env.APNS_TOPIC || 'dev.aiassist.nefertiti',
  // Web access (off per owner until turned on under Me). The most searches, and separately pages read, in one reply.
  webMaxUses: Math.min(10, Math.max(1, Number(process.env.WEB_MAX_USES ?? 3))),
  // Sites she never searches or reads: host names, comma separated.
  webBlockedDomains: process.env.WEB_BLOCKED_DOMAINS || '',
  // MCP servers she may use, as "name=address" pairs separated by commas, and their bearer tokens as "name=token" pairs.
  mcpServers: process.env.MCP_SERVERS || '',
  // More servers, added by the deployment itself (the Helm chart's bundled travel search). Same form as MCP_SERVERS.
  mcpServersExtra: process.env.MCP_SERVERS_EXTRA || '',
  mcpTokens: process.env.MCP_TOKENS || '',
  // "mock" replaces them with a pretend server (testing).
  mcpMode: process.env.MCP_MODE || 'live',
  // The most outside tool calls in one reply.
  mcpMaxCalls: Math.min(20, Math.max(1, Number(process.env.MCP_MAX_CALLS ?? 6))),
  monthlyBudgetUsd: Number(process.env.MONTHLY_BUDGET_USD ?? 250),
  // Errands: work she does in the background. The most minutes one may run, and how much it may read and call.
  errandMaxMinutes: Math.min(60, Math.max(1, Number(process.env.ERRAND_MAX_MINUTES ?? 10))),
  errandWebUses: Math.min(40, Math.max(1, Number(process.env.ERRAND_WEB_USES ?? 15))),
  errandToolCalls: Math.min(60, Math.max(1, Number(process.env.ERRAND_TOOL_CALLS ?? 30))),
};
export type Env = typeof env;
