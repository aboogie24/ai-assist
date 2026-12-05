import type { Client, VoiceStatus } from '@ai-assist/core';
import { createAudioPlayer, RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, type AudioPlayer } from 'expo-audio';
import { useCallback, useEffect, useRef, useState } from 'react';

const message = async (res: Response, fallback: string) => ((await res.json().catch(() => null)) as any)?.error?.message ?? fallback;

/**
 * Sends the recording with XMLHttpRequest: unlike fetch in this app, it can attach a file by its uri.
 * Resolves with the transcript.
 */
function upload(url: string, headers: Record<string, string>, form: FormData): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.timeout = 90_000;
    xhr.onload = () => {
      let json: any = null;
      try {
        json = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(String(json?.text ?? '').trim());
      else reject(new Error(json?.error?.message ?? `Request failed (${xhr.status}).`));
    };
    xhr.onerror = xhr.ontimeout = () => reject(new Error('Could not reach the server.'));
    xhr.send(form);
  });
}

/** Hold to talk, and her voice for the replies. */
export function useVoice(api: Client, getToken: () => string | null) {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const player = useRef<AudioPlayer | null>(null);
  /** True while a reply is being read aloud as it is written. */
  const [speaking, setSpeaking] = useState(false);
  /** The stretches of the reply being read aloud, the one playing first. */
  const line = useRef<AudioPlayer[]>([]);
  /** True while the finger is down. A quick tap can end before recording has started. */
  const held = useRef(false);
  const started = useRef(0);

  useEffect(() => {
    let live = true;
    api.voice().then((s) => live && setStatus(s), () => live && setStatus(null));
    return () => {
      live = false;
    };
  }, [api]);

  const auth = useCallback((): Record<string, string> => {
    const token = getToken();
    return token ? { authorization: `Bearer ${token}` } : {};
  }, [getToken]);

  const stopPlaying = useCallback(() => {
    player.current?.remove();
    player.current = null;
    setPlaying(null);
    for (const p of line.current) p.remove();
    line.current = [];
    setSpeaking(false);
  }, []);

  /** Adds the next stretch of the reply being written. It plays when the ones before it have finished. */
  const enqueue = useCallback(
    (partId: string) => {
      const p = createAudioPlayer({ uri: api.speechUrl(partId), headers: auth() });
      p.addListener('playbackStatusUpdate', (st) => {
        if (!st.didJustFinish || line.current[0] !== p) return;
        line.current.shift();
        p.remove();
        const next = line.current[0];
        if (next) next.play();
        else setSpeaking(false);
      });
      line.current.push(p);
      if (line.current.length > 1) return;
      setSpeaking(true);
      void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).then(() => line.current[0] === p && p.play());
    },
    [api, auth],
  );
  useEffect(() => stopPlaying, [stopPlaying]);

  /** Plays one of her replies aloud. */
  const play = useCallback(
    async (messageId: string) => {
      stopPlaying();
      setError(null);
      setPlaying(messageId);
      const uri = api.speakUrl(messageId);
      try {
        // Asking for the first byte makes the server prepare the audio, and gives a readable error if it cannot.
        const res = await fetch(uri, { headers: { ...auth(), range: 'bytes=0-0' } });
        if (!res.ok) throw new Error(await message(res, 'Could not get the audio.'));
        await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
        const p = createAudioPlayer({ uri, headers: auth() });
        player.current = p;
        p.addListener('playbackStatusUpdate', (st) => {
          if (st.didJustFinish && player.current === p) stopPlaying();
        });
        p.play();
      } catch (err) {
        setPlaying(null);
        setError(err instanceof Error ? err.message : 'Could not play the audio.');
      }
    },
    [api, auth, stopPlaying],
  );

  /** Finger down: start listening. */
  const start = useCallback(async () => {
    if (held.current || transcribing) return;
    held.current = true;
    setError(null);
    stopPlaying();
    try {
      const { granted } = await requestRecordingPermissionsAsync();
      if (!granted) {
        held.current = false;
        setError('The microphone is off for this app. Allow it in Settings.');
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      try {
        await recorder.prepareToRecordAsync();
      } catch {
        // Still prepared from a press that ended early. Android refuses to prepare twice, so let it go and try once more.
        await recorder.stop().catch(() => {});
        await recorder.prepareToRecordAsync();
      }
      if (!held.current) {
        // The finger lifted while it was getting ready: a quick tap, or a tap on the "allow the microphone" prompt.
        // Let the recorder go, or it stays prepared and every later press fails.
        await recorder.stop().catch(() => {});
        await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {});
        return;
      }
      recorder.record();
      started.current = Date.now();
      setRecording(true);
    } catch (err) {
      held.current = false;
      setRecording(false);
      // The phone's own reason is kept: without it this cannot be diagnosed from the screen.
      const why = err instanceof Error && err.message ? ` (${err.message.slice(0, 120)})` : '';
      setError(`Could not start the microphone.${why}`);
    }
  }, [recorder, stopPlaying, transcribing]);

  /** Finger up: stop, and hand the words to `onText`. */
  const stop = useCallback(
    async (onText: (text: string) => void) => {
      const was = held.current;
      held.current = false;
      if (!was || !started.current) return;
      const length = Date.now() - started.current;
      started.current = 0;
      setRecording(false);
      try {
        await recorder.stop();
        await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
        const uri = recorder.uri;
        if (!uri || length < 500) {
          setError('Hold the orb while you speak, then let go.');
          return;
        }
        setTranscribing(true);
        const form = new FormData();
        form.append('file', { uri, name: 'speech.m4a', type: 'audio/m4a' } as unknown as Blob);
        const text = await upload(`${api.baseUrl}/voice/transcribe`, auth(), form);
        if (text) onText(text);
        else setError('I did not catch any words.');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not reach the server.');
      } finally {
        setTranscribing(false);
      }
    },
    [api, auth, recorder],
  );

  /** Drops what is being recorded without sending it, for when the touch turned out to be a gesture. */
  const cancel = useCallback(async () => {
    if (!held.current) return;
    held.current = false;
    const was = started.current;
    started.current = 0;
    setRecording(false);
    if (!was) return;
    try {
      await recorder.stop();
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
    } catch {}
  }, [recorder]);

  return { available: Boolean(status?.provider), hasVoice: Boolean(status?.voiceId), recording, transcribing, playing, speaking, error, start, stop, cancel, play, enqueue, stopPlaying };
}
export type VoiceControls = ReturnType<typeof useVoice>;
