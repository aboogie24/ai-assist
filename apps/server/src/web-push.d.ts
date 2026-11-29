// The parts of the web-push package this server uses. The package ships no types.
declare module 'web-push' {
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: { vapidDetails: { subject: string; publicKey: string; privateKey: string }; TTL?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high'; topic?: string; timeout?: number },
  ): Promise<{ statusCode: number }>;
  export class WebPushError extends Error {
    statusCode: number;
    body: string;
  }
}
