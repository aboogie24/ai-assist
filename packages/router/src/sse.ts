/** The JSON payloads of a server-sent event stream, one per `data:` line. Lines that are not JSON are skipped. */
export async function* sseJson(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let buffer = '';
  const lines = function* (final: boolean): Generator<unknown> {
    const parts = buffer.split(/\r?\n/);
    buffer = final ? '' : (parts.pop() ?? '');
    for (const line of parts) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try {
        yield JSON.parse(data);
      } catch {
        // A line that is not JSON carries nothing for us.
      }
    }
  };
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    yield* lines(false);
  }
  buffer += decoder.decode();
  yield* lines(true);
}

/** What a failed HTTP status means, in words safe to show: it names the vendor and never repeats the server's own text. */
export function statusMessage(vendor: string, keyName: string, status: number): string {
  if (status === 401) return `The ${vendor} API key was rejected. Check ${keyName} in the server's settings.`;
  if (status === 403) return `This ${vendor} API key is not allowed to use that model.`;
  if (status === 404) return `${vendor} does not know that model. Check the model chosen under Me and the MODEL_* settings.`;
  if (status === 429) return `${vendor} is rate-limiting requests or the account is out of credit. Try again in a moment.`;
  if (status === 400) return `${vendor} rejected the request (400).`;
  if (status === 0) return `Could not reach ${vendor}. Check the server's internet connection.`;
  return `${vendor} returned an error (${status}).`;
}
