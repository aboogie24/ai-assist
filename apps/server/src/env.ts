import { DEFAULT_MODELS, type Effort, type ModelChoice, type TaskClass } from '@ai-assist/router';

const choice = (cls: TaskClass): ModelChoice => {
  const key = cls.toUpperCase();
  return {
    model: process.env[`MODEL_${key}`] || DEFAULT_MODELS[cls].model,
    effort: (process.env[`MODEL_${key}_EFFORT`] as Effort | undefined) || DEFAULT_MODELS[cls].effort,
  };
};

// Defaults match the Postgres container in compose.yaml (published on localhost:5433).
export const env = {
  port: Number(process.env.PORT ?? 4000),
  host: process.env.HOST ?? '0.0.0.0',
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://nefertiti:nefertiti-dev@localhost:5433/nefertiti',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  sessionDays: Number(process.env.SESSION_DAYS ?? 30),
  version: process.env.APP_VERSION ?? '0.4.0',
  // Where uploaded files are kept. In Docker this is a named volume.
  filesDir: process.env.FILES_DIR ?? './data/files',
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB ?? 25),

  // "anthropic" (needs ANTHROPIC_API_KEY) or "mock" (canned replies, no key, no spend).
  modelProvider: process.env.MODEL_PROVIDER || 'anthropic',
  hasAnthropicKey: Boolean(process.env.ANTHROPIC_API_KEY),
  models: { deep: choice('deep'), general: choice('general'), quick: choice('quick') } satisfies Record<TaskClass, ModelChoice>,
  // Voice: "elevenlabs" (needs ELEVENLABS_API_KEY) or "mock" (canned transcript and a tone, no key, no spend).
  speechProvider: process.env.SPEECH_PROVIDER || 'elevenlabs',
  elevenLabsKey: process.env.ELEVENLABS_API_KEY || '',
  // Used until a voice is chosen under Me.
  voiceId: process.env.ELEVENLABS_VOICE_ID || null,
  sttModel: process.env.ELEVENLABS_STT_MODEL || 'scribe_v3',
  ttsModel: process.env.ELEVENLABS_TTS_MODEL || 'eleven_flash_v2_5',
  monthlyBudgetUsd: Number(process.env.MONTHLY_BUDGET_USD ?? 250),
};
export type Env = typeof env;
