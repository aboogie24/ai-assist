import type { Voice } from '@ai-assist/core';

/** Speech in both directions. Audio is passed through and never written to disk. */
export interface SpeechProvider {
  name: string;
  sttModel: string;
  ttsModel: string;
  /** Turns recorded speech into text. `seconds` is the audio length the provider billed for. */
  transcribe(audio: Buffer, name: string, mime: string): Promise<{ text: string; seconds: number }>;
  /** Turns text into audio in the given voice. */
  speak(text: string, voiceId: string): Promise<{ audio: Buffer; mime: string }>;
  /** The licensed stock voices on the account. */
  voices(): Promise<Voice[]>;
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

// List prices in USD, read from elevenlabs.io/pricing/api on 2026-11-28.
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

    async speak(text, voiceId) {
      const res = await request(`/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, model_id: opts.ttsModel }),
      });
      return { audio: Buffer.from(await res.arrayBuffer()), mime: 'audio/mpeg' };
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

/** Canned speech for testing: no key, no spend, nothing leaves the machine. */
export function createMockSpeech(): SpeechProvider {
  return {
    name: 'mock',
    sttModel: 'mock-stt',
    ttsModel: 'mock-tts',
    async transcribe(audio) {
      return { text: 'This is a mock transcript of what you said.', seconds: Math.max(1, Math.round(audio.length / 16_000)) };
    },
    async speak() {
      return { audio: tone(0.6), mime: 'audio/wav' };
    },
    async voices() {
      return [
        { id: 'mock-voice-1', name: 'Mock voice one', description: 'A test voice. Plays a tone.', labels: { gender: 'female', accent: 'american' }, previewUrl: null },
        { id: 'mock-voice-2', name: 'Mock voice two', description: null, labels: { gender: 'female', accent: 'british' }, previewUrl: null },
      ];
    },
  };
}
