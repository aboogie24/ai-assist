import { PushDeviceInput, PushSubscribeInput, type PushStatus } from '@ai-assist/core';
import { and, eq, sql as dsql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { pushDevices, pushSubscriptions } from './db/schema.ts';
import { HttpError, type Ctx, type Delivery } from './http.ts';
import { isPushEndpoint } from './push.ts';

const MAX_BROWSERS = 10;
const MAX_PHONES = 10;

/**
 * What to tell the owner after a test, or null when every phone took it. A phone that did not take it is said
 * even when a browser did: that is the one they are usually asking about.
 */
export function testProblem(sent: Delivery): string | null {
  if (sent.problems.length) {
    const reached = [sent.phones ? `${sent.phones} phone${sent.phones === 1 ? '' : 's'}` : '', sent.browsers ? `${sent.browsers} browser${sent.browsers === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
    return `${reached ? `It reached ${reached}, but not every phone. ` : 'It did not reach your phone. '}${sent.problems.join(' ')}`;
  }
  return sent.browsers + sent.phones === 0 ? 'No browser or phone accepted it. Turn notifications on here and try again.' : null;
}

/** Notifications: which browsers and phones asked for them, and a way to try one. */
export function pushRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  const status = async (userId: string): Promise<PushStatus> => {
    const [{ n } = { n: 0 }] = await db.select({ n: dsql<number>`count(*)` }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
    const [{ p } = { p: 0 }] = await db.select({ p: dsql<number>`count(*)` }).from(pushDevices).where(eq(pushDevices.userId, userId));
    return { publicKey: ctx.push.publicKey, browsers: Number(n), phonePush: ctx.apns !== null, phones: Number(p) };
  };

  app.get('/push', async (req): Promise<PushStatus> => status((await ctx.requireUser(req)).id));

  // Called by a browser after the owner allowed notifications there. Safe to call again with the same subscription.
  app.post('/push/subscribe', async (req): Promise<PushStatus> => {
    const user = await ctx.requireUser(req);
    const input = PushSubscribeInput.parse(req.body);
    if (!isPushEndpoint(input.endpoint)) throw new HttpError(400, 'invalid_input', 'That is not a push address from a browser this server knows.');
    const known = await db.select({ endpoint: pushSubscriptions.endpoint }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, user.id));
    if (known.length >= MAX_BROWSERS && !known.some((k) => k.endpoint === input.endpoint)) throw new HttpError(409, 'too_many', 'Too many browsers are subscribed. Turn notifications off on one first.');
    await db
      .insert(pushSubscriptions)
      .values({ userId: user.id, endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth, userAgent: req.headers['user-agent']?.slice(0, 300) ?? null })
      .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId: user.id, p256dh: input.keys.p256dh, auth: input.keys.auth } });
    return status(user.id);
  });

  app.post('/push/unsubscribe', async (req): Promise<PushStatus> => {
    const user = await ctx.requireUser(req);
    const { endpoint } = PushSubscribeInput.pick({ endpoint: true }).parse(req.body);
    await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, user.id), eq(pushSubscriptions.endpoint, endpoint)));
    return status(user.id);
  });

  // Called by the phone app after the owner allowed notifications there. Safe to call again with the same token.
  // With no Apple key on this server nothing is kept, and the answer says so: the app then keeps checking by itself.
  app.post('/push/device', async (req): Promise<PushStatus> => {
    const user = await ctx.requireUser(req);
    const input = PushDeviceInput.parse(req.body);
    if (!ctx.apns) return status(user.id);
    const known = await db.select({ token: pushDevices.token }).from(pushDevices).where(eq(pushDevices.userId, user.id));
    if (known.length >= MAX_PHONES && !known.some((k) => k.token === input.token)) throw new HttpError(409, 'too_many', 'Too many phones are registered. Sign out on one first.');
    await db
      .insert(pushDevices)
      .values({ userId: user.id, token: input.token, sandbox: input.sandbox })
      .onConflictDoUpdate({ target: pushDevices.token, set: { userId: user.id, sandbox: input.sandbox } });
    return status(user.id);
  });

  app.post('/push/device/remove', async (req): Promise<PushStatus> => {
    const user = await ctx.requireUser(req);
    const { token } = PushDeviceInput.pick({ token: true }).parse(req.body);
    await db.delete(pushDevices).where(and(eq(pushDevices.userId, user.id), eq(pushDevices.token, token)));
    return status(user.id);
  });

  app.post('/push/test', async (req) => {
    const user = await ctx.requireUser(req);
    const sent = await ctx.deliver(user.id, { title: 'This is how I will reach you.', tag: 'test' });
    const problem = testProblem(sent);
    if (problem) throw new HttpError(409, 'not_delivered', problem);
    return { sent: sent.browsers + sent.phones };
  });
}
