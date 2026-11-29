import { VoiceChoice, type Transcript, type Voice, type VoiceStatus } from '@ai-assist/core';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { conversations, messages, modelCalls, users } from './db/schema.ts';
import { HttpError, type Ctx, type UserRow } from './http.ts';
import { redact } from './memory.ts';
import { monthSpendUsd } from './store.ts';
import { byteRange, speakable, speakCostUsd, SpeechError, transcribeCostUsd } from './voice.ts';

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const CACHE_ITEMS = 12;
const CACHE_MS = 10 * 60_000;
const VOICES_MS = 5 * 60_000;

export function voiceRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env, speech } = ctx;

  // Spoken replies are kept in memory for a few minutes only, so that a player asking for the same
  // audio in pieces (byte ranges) does not pay for it again. Nothing is written to disk.
  const spoken = new Map<string, { audio: Buffer; mime: string; at: number }>();
  let voiceList: { at: number; voices: Voice[] } | null = null;

  function need() {
    if (!speech) throw new HttpError(503, 'no_speech', 'Voice is not set up. Add ELEVENLABS_API_KEY to .env and restart the server.');
    return speech;
  }

  function fail(err: unknown): never {
    if (err instanceof SpeechError) {
      if (err.status === 401) throw new HttpError(502, 'speech_failed', 'ElevenLabs rejected the API key.');
      throw new HttpError(502, 'speech_failed', `The speech service failed: ${err.message}`);
    }
    throw err;
  }

  async function ledger(user: UserRow, purpose: 'transcribe' | 'speak', model: string, costUsd: number) {
    await db.insert(modelCalls).values({ userId: user.id, purpose, provider: need().name, model, taskClass: null, inputTokens: 0, outputTokens: 0, costUsd });
  }

  async function overBudget(user: UserRow) {
    return env.monthlyBudgetUsd > 0 && (await monthSpendUsd(db, user.id)) >= env.monthlyBudgetUsd;
  }

  const voiceOf = (user: UserRow) => user.voiceId ?? env.voiceId;

  app.get('/voice', async (req): Promise<VoiceStatus> => {
    const user = await ctx.requireUser(req);
    return { provider: speech?.name ?? null, voiceId: speech ? voiceOf(user) : null };
  });

  app.get('/voice/voices', async (req): Promise<Voice[]> => {
    await ctx.requireUser(req);
    const provider = need();
    if (voiceList && Date.now() - voiceList.at < VOICES_MS) return voiceList.voices;
    try {
      voiceList = { at: Date.now(), voices: await provider.voices() };
    } catch (err) {
      fail(err);
    }
    return voiceList.voices;
  });

  app.put('/voice/voice', async (req): Promise<VoiceStatus> => {
    const user = await ctx.requireUser(req);
    const provider = need();
    const { voiceId } = VoiceChoice.parse(req.body);
    await db.update(users).set({ voiceId }).where(eq(users.id, user.id));
    spoken.clear();
    return { provider: provider.name, voiceId };
  });

  // Speech to text. The audio goes to the speech provider and is not kept here.
  app.post('/voice/transcribe', async (req): Promise<Transcript> => {
    const user = await ctx.requireUser(req);
    const provider = need();
    if (!req.isMultipart()) throw new HttpError(400, 'invalid_input', 'Send the recording as multipart form data.');
    const part = await req.file();
    if (!part) throw new HttpError(400, 'invalid_input', 'No recording was sent.');
    let audio: Buffer;
    try {
      audio = await part.toBuffer();
    } catch {
      throw new HttpError(413, 'too_large', 'That recording is too long.');
    }
    if (audio.length === 0) throw new HttpError(400, 'invalid_input', 'That recording is empty.');
    if (audio.length > MAX_AUDIO_BYTES) throw new HttpError(413, 'too_large', 'That recording is too long.');
    if (await overBudget(user)) throw new HttpError(402, 'over_budget', 'This month’s budget is spent, so voice is off. You can still type.');

    let heard: { text: string; seconds: number };
    try {
      heard = await provider.transcribe(audio, part.filename?.slice(0, 80) || 'speech', part.mimetype || 'application/octet-stream');
    } catch (err) {
      fail(err);
    }
    await ledger(user, 'transcribe', provider.sttModel, transcribeCostUsd(heard.seconds));
    // The same filter as typed text, before the transcript is used or stored anywhere.
    return { text: redact(heard.text) };
  });

  // Text to speech, for one of her own replies. The client names the message rather than sending
  // text, so nothing private rides in a URL and she can only be made to say what she already said.
  app.get<{ Params: { id: string } }>('/voice/speak/:id', async (req, reply) => {
    const user = await ctx.requireUser(req);
    const provider = need();
    if (!isUuid(req.params.id)) throw new HttpError(404, 'not_found', 'No such reply.');
    const voiceId = voiceOf(user);
    if (!voiceId) throw new HttpError(409, 'no_voice', 'Choose her voice under Me first.');

    const key = `${req.params.id}:${voiceId}`;
    let hit = spoken.get(key);
    if (hit && Date.now() - hit.at > CACHE_MS) hit = undefined;
    if (!hit) {
      const [row] = await db
        .select({ m: messages })
        .from(messages)
        .innerJoin(conversations, eq(conversations.id, messages.conversationId))
        .where(and(eq(messages.id, req.params.id), eq(conversations.userId, user.id), eq(messages.role, 'assistant')))
        .limit(1);
      if (!row) throw new HttpError(404, 'not_found', 'No such reply.');
      const text = speakable(row.m.content);
      if (!text) throw new HttpError(400, 'invalid_input', 'There is nothing to say in that reply.');
      if (await overBudget(user)) throw new HttpError(402, 'over_budget', 'This month’s budget is spent, so voice is off.');
      let made: { audio: Buffer; mime: string };
      try {
        made = await provider.speak(text, voiceId);
      } catch (err) {
        fail(err);
      }
      await ledger(user, 'speak', provider.ttsModel, speakCostUsd(provider.ttsModel, text.length));
      hit = { ...made, at: Date.now() };
      spoken.set(key, hit);
      for (const old of spoken.keys()) {
        if (spoken.size <= CACHE_ITEMS) break;
        spoken.delete(old);
      }
    }

    const size = hit.audio.length;
    const range = byteRange(req.headers.range, size);
    reply.header('content-type', hit.mime);
    reply.header('accept-ranges', 'bytes');
    reply.header('cache-control', 'private, no-store');
    if (range) {
      reply.status(206);
      reply.header('content-range', `bytes ${range.start}-${range.end}/${size}`);
      return reply.send(hit.audio.subarray(range.start, range.end + 1));
    }
    return reply.send(hit.audio);
  });
}
