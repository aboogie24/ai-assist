import { createClient } from '@ai-assist/core';

// Same-origin: the web app proxies /api/* to the API server.
export const api = createClient({ baseUrl: '/api' });

export const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.');
