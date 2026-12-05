import type { Voice } from '@ai-assist/core';

/** Speech in both directions. Audio is passed through and never written to disk. */
export interface SpeechProvider {
  name: string;
  sttModel: string;
  ttsModel: string;
  /** Turns recorded speech into text. `seconds` is the audio length the provider billed for. */
  transcribe(audio: Buffer, name: string, mime: string): Promise<{ text: string; seconds: number }>;
  /** Turns text into audio in the given voice. `speed` is 1 for the voice's own pace. */
  speak(text: string, voiceId: string, speed?: number): Promise<GrowingAudio>;
  /** The licensed stock voices on the account. */
  voices(): Promise<Voice[]>;
}

/**
 * Audio that may still be arriving from the speech provider. It is handed on as soon as the provider has agreed to
 * make it, so a player can start on the first sound instead of waiting for the last. What has arrived is kept, so it
 * can be read from the start more than once, by a player that asks again or asks for a byte range later.
 */
export class GrowingAudio {
  private chunks: Buffer[] = [];
  private waiting: (() => void)[] = [];
  private joined: Buffer | null = null;
  size = 0;
  done = false;
  failed: unknown = null;

  constructor(
    public mime: string,
    source?: AsyncIterable<Uint8Array>,
  ) {
    if (source) void this.fill(source);
    else this.done = true;
  }

  static whole(audio: Buffer, mime: string): GrowingAudio {
    const a = new GrowingAudio(mime);
    a.chunks = [audio];
    a.size = audio.length;
    return a;
  }

  private async fill(source: AsyncIterable<Uint8Array>) {
    try {
      for await (const chunk of source) {
        if (!chunk.length) continue;
        this.chunks.push(Buffer.from(chunk));
        this.size += chunk.length;
        this.wake();
      }
    } catch (err) {
      this.failed = err instanceof SpeechError ? err : new SpeechError(0, 'The audio stopped arriving.');
    }
    this.done = true;
    this.wake();
  }

  private wake() {
    for (const go of this.waiting.splice(0)) go();
  }

  private more(): Promise<void> {
    return new Promise((go) => this.waiting.push(go));
  }

  /** Everything, once it has all arrived. Rejects if the provider failed part-way. */
  async whole(): Promise<Buffer> {
    while (!this.done) await this.more();
    if (this.failed) throw this.failed;
    return (this.joined ??= Buffer.concat(this.chunks));
  }

  /** At least `bytes` from the start, or everything if there is less. Rejects only if nothing can be given. */
  async head(bytes: number): Promise<Buffer> {
    while (!this.done && this.size < bytes) await this.more();
    if (this.failed && this.size === 0) throw this.failed;
    return Buffer.concat(this.chunks).subarray(0, bytes);
  }

  /** From the first byte, as it arrives. Ends when the audio does, and throws if the provider failed part-way. */
  async *read(): AsyncGenerator<Buffer> {
    for (let i = 0; ; ) {
      while (i < this.chunks.length) yield this.chunks[i++]!;
      if (this.done) break;
      await this.more();
    }
    if (this.failed) throw this.failed;
  }
}

/** Thrown when the speech provider refuses or fails. `status` is its HTTP status (0 when unreachable). */
export class SpeechError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

// List prices in USD, read from elevenlabs.io/pricing/api on 2026-12-01: v4, v3 and Multilingual v2 at $0.08 per 1,000
// characters; v4 Turbo, v3 Conversational and Flash at $0.04.
const TTS_PER_1K_CHARS: [RegExp, number][] = [[/flash|turbo|conversational/, 0.04]];
const TTS_DEFAULT_PER_1K_CHARS = 0.08;
const STT_PER_HOUR = 0.2;

export const speakCostUsd = (model: string, chars: number) => ((TTS_PER_1K_CHARS.find(([re]) => re.test(model))?.[1] ?? TTS_DEFAULT_PER_1K_CHARS) * chars) / 1000;
export const transcribeCostUsd = (seconds: number) => (STT_PER_HOUR * seconds) / 3600;

/** The longest reply she will read aloud in one go. Longer replies are cut at a sentence end. */
export const MAX_SPOKEN_CHARS = 2500;

const tableCells = (line: string) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim());
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** A table cannot be read aloud as a grid, so each row becomes a sentence: "Price: $310, Airline: British Airways." */
function tablesAsSentences(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const next = lines[i + 1];
    if (!lines[i]!.includes('|') || next === undefined || !next.includes('-') || !TABLE_RULE.test(next)) {
      out.push(lines[i]!);
      continue;
    }
    const head = tableCells(lines[i]!);
    i += 2;
    for (; i < lines.length && lines[i]!.trim() && lines[i]!.includes('|'); i++) {
      const row = tableCells(lines[i]!);
      out.push(`${row.map((cell, n) => (cell ? (head[n] ? `${head[n]}: ${cell}` : cell) : '')).filter(Boolean).join(', ')}.`);
    }
    i -= 1;
  }
  return out.join('\n');
}

/** Makes a written reply fit to be read aloud: no markdown marks, tables, code or links, and not too long. */
export function speakable(text: string, max = MAX_SPOKEN_CHARS): string {
  let out = tablesAsSentences(text)
    .replace(/```[\s\S]*?```/g, ' (code, on screen) ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|\*|_|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
  if (out.length > max) {
    const cut = out.slice(0, max);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '), cut.lastIndexOf('\n'));
    out = `${(end > max * 0.5 ? cut.slice(0, end + 1) : cut).trim()} The rest is on screen.`;
  }
  return out;
}

const FIRST_PIECE = 24;
const NEXT_PIECE = 120;
// The end of a sentence or a line. A list number ("2. ") is not the end of a sentence.
const SENTENCE_END = /(?<!^[ \t]*\d{1,3})[.!?…]["'”’)\]*_]*\s+|\n+/gm;

/** Where the text so far can be cut and read aloud: after a whole sentence, outside a code block, and not part-way through a table. */
function cutPoint(text: string, min: number): number {
  let best = 0;
  for (const m of text.matchAll(SENTENCE_END)) {
    const at = m.index + m[0].length;
    if (at < min) continue;
    const before = text.slice(0, at);
    if ((before.match(/```/g)?.length ?? 0) % 2 === 1) continue;
    // A line with a bar in it may be a table whose next row has not arrived yet.
    if (before.trimEnd().split('\n').at(-1)!.includes('|')) continue;
    best = at;
  }
  return best;
}

/**
 * Cuts a reply into stretches to read aloud while it is still being written. The first is short, so she
 * starts speaking early; later ones are longer, which sounds more natural. In all she says no more than `max`.
 */
export function speechCutter(max = MAX_SPOKEN_CHARS) {
  let pending = '';
  let said = 0;
  let full = false;
  function take(upTo: number): string[] {
    if (full || upTo <= 0) return [];
    const raw = pending.slice(0, upTo);
    pending = pending.slice(upTo);
    const whole = speakable(raw, Number.MAX_SAFE_INTEGER);
    if (!/[\p{L}\p{N}]/u.test(whole)) return [];
    let text = whole;
    if (said + whole.length > max) {
      full = true;
      pending = '';
      text = max - said < 80 ? 'The rest is on screen.' : speakable(raw, max - said);
    }
    said += text.length;
    return [text];
  }
  return {
    /** More of the reply has been written. Returns the stretches that are now ready, usually none or one. */
    push(delta: string): string[] {
      if (full) return [];
      pending += delta;
      return take(cutPoint(pending, said ? NEXT_PIECE : FIRST_PIECE));
    },
    /** The reply is complete: whatever is left. */
    end(): string[] {
      return take(pending.length);
    },
  };
}

/** Reads a single `Range: bytes=a-b` header. Null means "send everything". */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | null {
  const m = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!m || (!m[1] && !m[2])) return null;
  let start: number;
  let end: number;
  if (!m[1]) {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  return start > end || start >= size ? null : { start, end };
}

/**
 * Licensed stock voices only: ElevenLabs' own, and ones added from its Voice Library, where the
 * voice actor shared their voice for use. Never a clone made on this account, and no celebrity voices.
 */
export function isStockVoice(v: { category?: string; is_owner?: boolean; sharing?: { status?: string } | null }): boolean {
  if (v.category === 'premade') return true;
  if (v.category === 'famous' || v.category === 'cloned') return false;
  return v.is_owner === false && v.sharing?.status === 'copied';
}

const API = 'https://api.elevenlabs.io';

export function createElevenLabs(opts: { apiKey: string; sttModel: string; ttsModel: string; fetch?: typeof fetch }): SpeechProvider {
  const doFetch = opts.fetch ?? fetch;

  async function request(path: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await doFetch(API + path, { ...init, headers: { 'xi-api-key': opts.apiKey, ...init.headers }, signal: AbortSignal.timeout(60_000) });
    } catch {
      throw new SpeechError(0, 'Could not reach ElevenLabs.');
    }
    if (!res.ok) {
      const body: any = await res.json().catch(() => null);
      const detail = body?.detail;
      const message = typeof detail === 'string' ? detail : (detail?.message ?? `ElevenLabs answered ${res.status}.`);
      throw new SpeechError(res.status, String(message).slice(0, 300));
    }
    return res;
  }

  return {
    name: 'elevenlabs',
    sttModel: opts.sttModel,
    ttsModel: opts.ttsModel,

    async transcribe(audio, name, mime) {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(audio)], { type: mime }), name);
      form.append('model_id', opts.sttModel);
      form.append('tag_audio_events', 'false');
      const json: any = await (await request('/v1/speech-to-text', { method: 'POST', body: form })).json();
      const words: { end?: number }[] = Array.isArray(json?.words) ? json.words : [];
      const seconds = Number(json?.audio_duration_secs ?? words.at(-1)?.end ?? 0);
      return { text: String(json?.text ?? '').trim(), seconds: Number.isFinite(seconds) ? seconds : 0 };
    },

    async speak(text, voiceId, speed = 1) {
      const res = await request(`/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, model_id: opts.ttsModel, ...(speed === 1 ? {} : { voice_settings: { speed } }) }),
      });
      // The answer is handed on as it arrives: ElevenLabs sends the start of the audio well before the end.
      return new GrowingAudio('audio/mpeg', res.body ? (res.body as unknown as AsyncIterable<Uint8Array>) : undefined);
    },

    async voices() {
      const out: Voice[] = [];
      let token: string | null = null;
      // Three pages of 100 is far more than a personal account holds.
      for (let page = 0; page < 3; page++) {
        const query = new URLSearchParams({ page_size: '100', include_total_count: 'false' });
        if (token) query.set('next_page_token', token);
        const json: any = await (await request(`/v2/voices?${query}`, { method: 'GET' })).json();
        for (const v of json?.voices ?? []) {
          if (!isStockVoice(v)) continue;
          out.push({
            id: String(v.voice_id),
            name: String(v.name ?? 'Unnamed'),
            description: v.description ? String(v.description) : null,
            labels: Object.fromEntries(Object.entries(v.labels ?? {}).map(([k, val]) => [k, String(val)])),
            previewUrl: typeof v.preview_url === 'string' && v.preview_url.startsWith('https://') ? v.preview_url : null,
          });
        }
        token = json?.has_more ? (json.next_page_token ?? null) : null;
        if (!token) break;
      }
      return out;
    },
  };
}

/** A short, quiet tone as a WAV file, so the mock provider returns audio a player accepts. */
function tone(seconds: number): Buffer {
  const rate = 16_000;
  const n = Math.floor(rate * seconds);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const fade = Math.min(1, i / 800, (n - i) / 800);
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 6000 * fade), 44 + i * 2);
  }
  return buf;
}

const MOCK_WHOLE_BYTES = 60_000;

/** Canned speech for testing: no key, no spend, nothing leaves the machine. */
export function createMockSpeech(): SpeechProvider {
  return {
    name: 'mock',
    sttModel: 'mock-stt',
    ttsModel: 'mock-tts',
    // More audio gives more words, so words can be watched arriving while the recording is still going.
    async transcribe(audio) {
      const words = 'This is a mock transcript of what you said.'.split(' ');
      const heard = audio.length >= MOCK_WHOLE_BYTES ? words : words.slice(0, Math.max(1, Math.ceil((audio.length / MOCK_WHOLE_BYTES) * words.length)));
      return { text: heard.join(' '), seconds: Math.max(1, Math.round(audio.length / 16_000)) };
    },
    // A longer stretch gives a longer tone, and a faster voice a shorter one.
    async speak(text, _voiceId, speed = 1) {
      return GrowingAudio.whole(tone(Math.min(3, 0.3 + text.length * 0.012) / speed), 'audio/wav');
    },
    async voices() {
      return [
        { id: 'mock-voice-1', name: 'Mock voice one', description: 'A test voice. Plays a tone.', labels: { gender: 'female', accent: 'american' }, previewUrl: null },
        { id: 'mock-voice-2', name: 'Mock voice two', description: null, labels: { gender: 'female', accent: 'british' }, previewUrl: null },
      ];
    },
  };
}
