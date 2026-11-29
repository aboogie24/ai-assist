'use client';

import type { VoiceStatus } from '@ai-assist/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from './api';

const EXT: [string, string][] = [['webm', 'webm'], ['mp4', 'm4a'], ['ogg', 'ogg'], ['wav', 'wav']];
/** Recordings longer than this are stopped and sent. */
const MAX_RECORD_MS = 120_000;

/** Microphone in, her voice out. `active` turns the status check on (the Presence bar being open). */
export function useVoice(active: boolean) {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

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
      rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
      rec.onstop = async () => {
        media.getTracks().forEach((t) => t.stop());
        if (timer.current) clearTimeout(timer.current);
        recorder.current = null;
        setRecording(false);
        const type = rec.mimeType || chunks[0]?.type || 'audio/webm';
        const blob = new Blob(chunks, { type });
        if (blob.size < 1200) {
          setError('I did not catch anything. Hold a little longer.');
          return;
        }
        setTranscribing(true);
        try {
          const ext = EXT.find(([k]) => type.includes(k))?.[1] ?? 'webm';
          const { text } = await api.transcribe(blob, `speech.${ext}`);
          if (text.trim()) onText(text.trim());
          else setError('I did not catch any words.');
        } catch (err) {
          setError(errorText(err));
        } finally {
          setTranscribing(false);
        }
      };
      recorder.current = rec;
      rec.start();
      setRecording(true);
      timer.current = setTimeout(() => rec.state === 'recording' && rec.stop(), MAX_RECORD_MS);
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
      setRecording(false);
    }
    stopPlaying();
    setError(null);
  }, [active, stopPlaying]);

  return { available: Boolean(status?.provider), hasVoice: Boolean(status?.voiceId), recording, transcribing, playing, error, start, stop, play, stopPlaying };
}
