'use client';

import type { VoiceStatus } from '@ai-assist/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from './api';

const EXT: [string, string][] = [['webm', 'webm'], ['mp4', 'm4a'], ['ogg', 'ogg'], ['wav', 'wav']];
/** Recordings longer than this are stopped and sent. */
const MAX_RECORD_MS = 120_000;
/** While recording, what has been said so far is sent for its words this often, and no longer than this into a recording. */
const HEAR_EVERY_MS = 2000;
const HEAR_UNTIL_MS = 60_000;

/** Microphone in, her voice out. `active` turns the status check on (the Presence bar being open). */
export function useVoice(active: boolean) {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  /** True while a reply is being read aloud as it is written. */
  const [speaking, setSpeaking] = useState(false);
  /** The words heard so far, while the microphone is still on. */
  const [heard, setHeard] = useState('');
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hearing = useRef<ReturnType<typeof setInterval> | null>(null);
  /** The stretches of the reply being read aloud, the one playing first. */
  const line = useRef<HTMLAudioElement[]>([]);

  useEffect(() => {
    if (!active) return;
    let live = true;
    api.voice().then((s) => live && setStatus(s), () => live && setStatus(null));
    return () => {
      live = false;
    };
  }, [active]);

  const stopPlaying = useCallback(() => {
    audio.current?.pause();
    audio.current = null;
    setPlaying(null);
    for (const el of line.current) {
      el.onended = el.onerror = null;
      el.pause();
    }
    line.current = [];
    setSpeaking(false);
  }, []);

  /** Adds the next stretch of the reply being written. It plays when the ones before it have finished. */
  const enqueue = useCallback((partId: string) => {
    const el = new Audio(api.speechUrl(partId));
    // Fetched now, so it is ready the moment the one before it ends.
    el.preload = 'auto';
    const begin = (next: HTMLAudioElement) =>
      next.play().catch((err) => {
        if (line.current[0] !== next) return;
        line.current = [];
        setSpeaking(false);
        if (err?.name === 'NotAllowedError') setError('The browser blocked the sound. Press “Hear it”.');
      });
    // A stretch that fails to load is skipped, so one bad piece does not silence the rest.
    el.onended = el.onerror = () => {
      if (line.current[0] !== el) return;
      line.current.shift();
      const next = line.current[0];
      if (next) void begin(next);
      else setSpeaking(false);
    };
    line.current.push(el);
    if (line.current.length === 1) {
      setSpeaking(true);
      void begin(el);
    }
  }, []);

  /** Plays one of her replies aloud. */
  const play = useCallback(
    (messageId: string) => {
      stopPlaying();
      setError(null);
      const el = new Audio(api.speakUrl(messageId));
      audio.current = el;
      setPlaying(messageId);
      const done = () => audio.current === el && (audio.current = null, setPlaying(null));
      el.onended = done;
      el.onerror = () => {
        if (audio.current !== el) return;
        done();
        // The audio element hides the reason, so ask the server for it.
        fetch(api.speakUrl(messageId), { headers: { range: 'bytes=0-0' }, credentials: 'include' })
          .then(async (res) => setError(res.ok ? 'Could not play the audio.' : ((await res.json().catch(() => null))?.error?.message ?? 'Could not play the audio.')))
          .catch(() => setError('Could not reach the server.'));
      };
      el.play().catch((err) => {
        if (audio.current !== el) return;
        done();
        if (err?.name === 'NotAllowedError') setError('The browser blocked the sound. Press “Hear it”.');
      });
    },
    [stopPlaying],
  );

  /** Starts listening. `onText` gets the transcript once recording stops. */
  const start = useCallback(
    async (onText: (text: string) => void) => {
      if (recorder.current) return;
      setError(null);
      stopPlaying();
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        setError('This browser only allows the microphone on localhost or HTTPS.');
        return;
      }
      let media: MediaStream;
      try {
        media = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        setError('The microphone is blocked. Allow it for this site and try again.');
        return;
      }
      const rec = new MediaRecorder(media);
      const chunks: Blob[] = [];
      const began = Date.now();
      const file = () => {
        const type = rec.mimeType || chunks[0]?.type || 'audio/webm';
        return { blob: new Blob(chunks, { type }), name: `speech.${EXT.find(([k]) => type.includes(k))?.[1] ?? 'webm'}` };
      };
      rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
      rec.onstop = async () => {
        media.getTracks().forEach((t) => t.stop());
        if (timer.current) clearTimeout(timer.current);
        if (hearing.current) clearInterval(hearing.current);
        recorder.current = null;
        setRecording(false);
        const { blob, name } = file();
        if (blob.size < 1200) {
          setHeard('');
          setError('I did not catch anything. Hold a little longer.');
          return;
        }
        setTranscribing(true);
        try {
          const { text } = await api.transcribe(blob, name);
          if (text.trim()) onText(text.trim());
          else setError('I did not catch any words.');
        } catch (err) {
          setError(errorText(err));
        } finally {
          setTranscribing(false);
          setHeard('');
        }
      };
      recorder.current = rec;
      setHeard('');
      // In one-second pieces, so what has been said so far can be sent for its words while the recording goes on.
      rec.start(1000);
      setRecording(true);
      timer.current = setTimeout(() => rec.state === 'recording' && rec.stop(), MAX_RECORD_MS);
      // The words so far, every couple of seconds. The whole recording is still sent at the end, and that
      // transcript is the one that is used; these are only for showing. A failed one is skipped.
      let asking = false;
      let sent = 0;
      hearing.current = setInterval(() => {
        if (rec.state !== 'recording' || asking || chunks.length === sent || Date.now() - began > HEAR_UNTIL_MS) return;
        asking = true;
        sent = chunks.length;
        const { blob, name } = file();
        api
          .transcribe(blob, name)
          .then(({ text }) => recorder.current === rec && rec.state === 'recording' && text.trim() && setHeard(text.trim()))
          .catch(() => undefined)
          .finally(() => (asking = false));
      }, HEAR_EVERY_MS);
    },
    [stopPlaying],
  );

  const stop = useCallback(() => {
    if (recorder.current?.state === 'recording') recorder.current.stop();
  }, []);

  // Closing the bar stops the microphone and the sound.
  useEffect(() => {
    if (active) return;
    if (recorder.current?.state === 'recording') {
      recorder.current.onstop = null;
      recorder.current.stream.getTracks().forEach((t) => t.stop());
      recorder.current.stop();
      recorder.current = null;
      if (hearing.current) clearInterval(hearing.current);
      setRecording(false);
      setHeard('');
    }
    stopPlaying();
    setError(null);
  }, [active, stopPlaying]);

  return { available: Boolean(status?.provider), hasVoice: Boolean(status?.voiceId), recording, transcribing, playing, speaking, heard, error, start, stop, play, enqueue, stopPlaying };
}
