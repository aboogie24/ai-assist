import { randomBytes, timingSafeEqual } from 'node:crypto';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import { LoginInput, SESSION_COOKIE, SetupInput, type Health, type Session, type User } from '@ai-assist/core';
import { createAnthropicProvider, createGeminiProvider, createMockProvider, createOllamaProvider, createOpenAiProvider, createVendors, listOllamaModels, LOCAL_PREFIX, type Provider, type Vendor } from '@ai-assist/router';
import { and, eq, gt } from 'drizzle-orm';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { createLimiter, hashPassword, hashToken, newSessionToken, verifyPassword } from './auth.ts';
import type { Db, Sql } from './db/index.ts';
import { pushDevices, pushSubscriptions, sessions, users } from './db/schema.ts';
import { apnsConfig, apnsProblem, createApns, createMockApns } from './apns.ts';
import { createMockPush, createPush, loadVapidKeys } from './push.ts';
import { actionRoutes } from './routes-actions.ts';
import { backupRoutes } from './routes-backup.ts';
import { profileRoutes } from './routes-profile.ts';
import { mcpRoutes } from './routes-mcp.ts';
import { mcpServeRoutes } from './routes-mcp-serve.ts';
import { skillRoutes } from './routes-skills.ts';
import { giveStarters, giveStartersToAll } from './starters.ts';
import { boardRoutes } from './routes-board.ts';
import { taskRoutes } from './routes-tasks.ts';
import { createMcp, createMockMcp, parseServers, parseTokens, withExtraServers } from './mcp.ts';
import { webRoutes } from './routes-web.ts';
import { modelRoutes } from './routes-models.ts';
import { pushRoutes } from './routes-push.ts';
import type { Env } from './env.ts';
import { HttpError, type Ctx } from './http.ts';
import { createMockTrello } from './connectors.ts';
import { createGoogle, createMockGoogle } from './google.ts';
import { atlasRoutes } from './routes-atlas.ts';
import { proactiveRoutes } from './routes-proactive.ts';
import { errandRoutes } from './routes-errands.ts';
import { routineRoutes } from './routes-routines.ts';
import { chatRoutes } from './routes-chat.ts';
import { connectorRoutes } from './routes-connectors.ts';
import { importRoutes } from './routes-import.ts';
import { memoryRoutes } from './routes-memory.ts';
import { tidyRoutes } from './routes-tidy.ts';
import { embedRoutes } from './routes-embed.ts';
import { pickEmbedder } from './embed.ts';
import { setAtRestKey } from './atrest.ts';
import { prepareAtRest } from './atrest-start.ts';
import { loadSecretsKey, readKeyFile } from './connectors.ts';
import { streamRoutes } from './routes-stream.ts';
import { voiceRoutes } from './routes-voice.ts';
import { createElevenLabs, createMockSpeech, type SpeechProvider } from './voice.ts';

function pickProvider(env: Env): Provider | null {
  if (env.modelProvider === 'mock') return createMockProvider();
  if (env.modelProvider !== 'anthropic') return null;
  return createVendors({
    ...(env.hasAnthropicKey ? { anthropic: createAnthropicProvider() } : {}),
    ...(env.openAiKey && env.openAiChat ? { openai: createOpenAiProvider({ apiKey: env.openAiKey, baseUrl: env.openAiBaseUrl }) } : {}),
    ...(env.geminiKey ? { google: createGeminiProvider({ apiKey: env.geminiKey }) } : {}),
    ...(env.ollamaUrl ? { local: createOllamaProvider({ baseUrl: env.ollamaUrl, context: env.ollamaContext }) } : {}),
  });
}

/**
 * The local models on offer, asked of the Ollama server at most once a minute. With OLLAMA_MODELS set it is that
 * list as given; the mock offers the list without a server.
 */
export function localModelsOf(env: Env): () => Promise<string[]> {
  const listed = env.ollamaModels.map((m) => (m.startsWith(LOCAL_PREFIX) ? m : `${LOCAL_PREFIX}${m}`));
  let kept: { at: number; models: string[] } | null = null;
  return async () => {
    if (listed.length || env.modelProvider === 'mock') return listed;
    if (!env.ollamaUrl) return [];
    if (!kept || Date.now() - kept.at > 60_000) kept = { at: Date.now(), models: await listOllamaModels(env.ollamaUrl) };
    return kept.models;
  };
}

/** The vendors this server can reach. The mock stands in for all of them. */
export function vendorsOf(env: Env): Vendor[] {
  if (env.modelProvider === 'mock') return ['anthropic', 'openai', 'google', 'local'];
  return [...(env.ollamaUrl ? (['local'] as const) : []), ...(env.hasAnthropicKey ? (['anthropic'] as const) : []), ...(env.openAiKey && env.openAiChat ? (['openai'] as const) : []), ...(env.geminiKey ? (['google'] as const) : [])];
}

function pickSpeech(env: Env): SpeechProvider | null {
  if (env.speechProvider === 'mock') return createMockSpeech();
  if (env.speechProvider === 'elevenlabs' && env.elevenLabsKey) return createElevenLabs({ apiKey: env.elevenLabsKey, sttModel: env.sttModel, ttsModel: env.ttsModel });
  return null;
}

export async function buildApp({ db, sql, env }: { db: Db; sql: Sql; env: Env }) {
  // Only the last `trustProxyHops` addresses in X-Forwarded-For are believed, so a caller cannot invent their own
  // address to get round the sign-in limit.
  const hops = Math.max(0, Math.floor(env.trustProxyHops) || 0);
  // Hop 0 is whoever connected to this server directly (the web app); each further hop is one address back in the header.
  const app = Fastify({ logger: true, trustProxy: hops > 0 ? (_address: string, hop: number) => hop < hops : false });
  // Before any query: memory text is stored encrypted, and the key has to be the one it was encrypted with.
  const atRestKey = await loadSecretsKey(env.secretsKey, env.filesDir);
  setAtRestKey(atRestKey);
  await prepareAtRest(sql, { info: (msg) => app.log.info(msg) }, { key: atRestKey, oldKey: env.secretsKey ? await readKeyFile(env.filesDir) : null });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: env.maxUploadMb * 1024 * 1024, files: 1 } });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message } });
    }
    if (err instanceof ZodError) {
      const first = err.issues[0];
      const message = first ? `${first.path.join('.') || 'input'}: ${first.message}` : 'Invalid input.';
      return reply.status(400).send({ error: { code: 'invalid_input', message } });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) {
      return reply.status(status).send({ error: { code: 'bad_request', message: (err as Error).message } });
    }
    app.log.error(err);
    return reply.status(500).send({ error: { code: 'internal', message: 'Something went wrong on the server.' } });
  });

  const toUser = (u: typeof users.$inferSelect): User => ({
    id: u.id,
    name: u.name,
    createdAt: u.createdAt.toISOString(),
  });

  function readToken(req: FastifyRequest): string | null {
    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ')) return auth.slice(7).trim() || null;
    return req.cookies[SESSION_COOKIE] ?? null;
  }

  // The scheduler asks for briefs through the chat route, as the owner. It proves who it is with a secret made
  // at start-up and never stored or sent anywhere, so nothing outside this process can use it.
  const internalSecret = randomBytes(32).toString('hex');
  const internalToken = (userId: string) => `internal.${internalSecret}.${userId}`;

  async function currentUser(req: FastifyRequest) {
    const token = readToken(req);
    if (!token) return null;
    if (token.startsWith('internal.')) {
      const [, secret, userId] = token.split('.');
      const given = Buffer.from(secret ?? '');
      const real = Buffer.from(internalSecret);
      if (given.length !== real.length || !timingSafeEqual(given, real) || !userId) return null;
      return (await db.select().from(users).where(eq(users.id, userId)).limit(1))[0] ?? null;
    }
    const rows = await db
      .select({ user: users })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date())))
      .limit(1);
    return rows[0]?.user ?? null;
  }

  async function startSession(req: FastifyRequest, reply: FastifyReply, user: typeof users.$inferSelect): Promise<Session> {
    const token = newSessionToken();
    const expiresAt = new Date(Date.now() + env.sessionDays * 86_400_000);
    await db.insert(sessions).values({
      userId: user.id,
      tokenHash: hashToken(token),
      userAgent: req.headers['user-agent']?.slice(0, 300) ?? null,
      expiresAt,
    });
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.cookieSecure,
      path: '/',
      expires: expiresAt,
    });
    // The token is also returned for clients that cannot use cookies (mobile).
    return { user: toUser(user), token };
  }

  const loginLimiter = createLimiter(8, 5 * 60_000);

  app.get('/health', async (_req, reply): Promise<Health> => {
    let dbOk = false;
    try {
      await sql`select 1`;
      dbOk = true;
    } catch (err) {
      app.log.error(err);
    }
    if (!dbOk) reply.status(503);
    return { ok: dbOk, db: dbOk, version: env.version, time: new Date().toISOString() };
  });

  app.get('/auth/status', async () => {
    const rows = await db.select({ id: users.id }).from(users).limit(1);
    return { setupRequired: rows.length === 0, setupCode: rows.length === 0 && Boolean(env.setupToken) };
  });

  // First run only: whoever reaches the server first claims it as the owner.
  app.post('/auth/setup', async (req, reply) => {
    const input = SetupInput.parse(req.body);
    if (env.setupToken) {
      if (!loginLimiter.allow(req.ip)) throw new HttpError(429, 'too_many_attempts', 'Too many attempts. Wait a few minutes and try again.');
      const given = Buffer.from(input.token ?? '');
      const real = Buffer.from(env.setupToken);
      if (given.length !== real.length || !timingSafeEqual(given, real)) throw new HttpError(403, 'wrong_setup_code', 'That setup code is not right. It is the SETUP_TOKEN this server was started with.');
    }
    const passwordHash = await hashPassword(input.password);
    const user = await db.transaction(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(4242)');
      const existing = await tx.select({ id: users.id }).from(users).limit(1);
      if (existing.length > 0) throw new HttpError(409, 'already_set_up', 'This server already has an owner. Sign in instead.');
      const [created] = await tx.insert(users).values({ name: input.name, passwordHash }).returning();
      await giveStarters(tx, created!.id);
      return created!;
    });
    return startSession(req, reply, user);
  });

  app.post('/auth/login', async (req, reply) => {
    if (!loginLimiter.allow(req.ip)) {
      throw new HttpError(429, 'too_many_attempts', 'Too many sign-in attempts. Wait a few minutes and try again.');
    }
    const input = LoginInput.parse(req.body);
    const [owner] = await db.select().from(users).limit(1);
    if (!owner) throw new HttpError(409, 'setup_required', 'This server has no owner yet. Set it up first.');
    if (!(await verifyPassword(input.password, owner.passwordHash))) {
      throw new HttpError(401, 'wrong_password', 'That password is not right.');
    }
    loginLimiter.clear(req.ip);
    return startSession(req, reply, owner);
  });

  app.post('/auth/logout', async (req, reply) => {
    const token = readToken(req);
    if (token) await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  const push = env.pushMode === 'mock' ? createMockPush((line) => app.log.info(line)) : createPush(await loadVapidKeys(env.filesDir), env.pushSubject);

  // Push to phones: off without an Apple key. A key that cannot be read stops the start, so it is noticed.
  const apnsSet = env.pushMode === 'mock' ? null : apnsConfig(env);
  const apns = env.pushMode === 'mock' ? createMockApns((line) => app.log.info(line)) : apnsSet ? createApns(apnsSet) : null;
  // Said once at each start, so the log answers "is push to phones on?" without anyone reading the settings.
  app.log.info(env.pushMode === 'mock' ? 'Push to phones: mock, nothing is sent to Apple.' : apnsSet ? `Push to phones: on, for the app ${apnsSet.topic}.` : 'Push to phones: off. APNS_KEY, APNS_KEY_ID and APNS_TEAM_ID are not set.');

  const named = parseServers(withExtraServers(env.mcpServers, env.mcpServersExtra));
  for (const problem of named.problems) app.log.warn(problem);

  const ctx: Ctx = {
    writer: null,
    tools: null,
    skills: null,
    tasks: null,
    board: null,
    errands: null,
    doer: null,
    // Always there, even with no server named: the owner can add one under Me → Connections.
    mcp: env.mcpMode === 'mock' ? createMockMcp() : createMcp(named.servers, parseTokens(env.mcpTokens)),
    push,
    apns,
    async notify(userId, message) {
      const sent = await ctx.deliver(userId, message);
      return sent.browsers + sent.phones;
    },
    async deliver(userId, message) {
      const sent = { browsers: 0, phones: 0, problems: [] as string[] };
      const problem = (line: string) => {
        if (!sent.problems.includes(line)) sent.problems.push(line);
      };
      try {
        for (const sub of await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId))) {
          const result = await push.send(sub, message);
          if (result.ok) sent.browsers += 1;
          // The browser dropped it (notifications turned off there, or site data cleared): stop trying.
          else if (result.gone) await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
          else app.log.warn({ status: result.status }, 'a push notification was not accepted');
        }
        if (apns) {
          for (const device of await db.select().from(pushDevices).where(eq(pushDevices.userId, userId))) {
            const result = await apns.send(device, message);
            if (result.ok) sent.phones += 1;
            else {
              problem(apnsProblem(result.status, result.reason));
              // The app was removed from that phone, or notifications were reset there: stop trying.
              if (result.gone) await db.delete(pushDevices).where(eq(pushDevices.id, device.id));
              app.log.warn({ status: result.status, reason: result.reason, forgotten: result.gone }, 'a push notification to a phone was not accepted');
            }
          }
        }
      } catch (err) {
        app.log.warn({ err }, 'push notifications could not be sent');
      }
      return sent;
    },
    db,
    sql,
    env,
    provider: pickProvider(env),
    vendors: vendorsOf(env),
    localModels: localModelsOf(env),
    speech: pickSpeech(env),
    embedder: pickEmbedder(env),
    aloud: null,
    google: env.googleMode === 'mock' ? createMockGoogle() : env.googleClientId && env.googleClientSecret ? createGoogle({ clientId: env.googleClientId, clientSecret: env.googleClientSecret }) : null,
    trelloFactory: env.trelloMode === 'mock' ? createMockTrello : undefined,
    async requireUser(req) {
      const user = await currentUser(req);
      if (!user) throw new HttpError(401, 'not_signed_in', 'Sign in first.');
      return user;
    },
  };
  if (!ctx.provider) app.log.warn('No model provider configured: set ANTHROPIC_API_KEY (or MODEL_PROVIDER=mock for canned replies).');

  app.get('/me', async (req) => toUser(await ctx.requireUser(req)));

  chatRoutes(app, ctx);
  memoryRoutes(app, ctx);
  importRoutes(app, ctx);
  tidyRoutes(app, ctx);
  embedRoutes(app, ctx);
  streamRoutes(app, ctx);
  voiceRoutes(app, ctx);
  await connectorRoutes(app, ctx);
  await mcpRoutes(app, ctx);
  mcpServeRoutes(app, ctx);
  atlasRoutes(app, ctx);
  // Before the proactive module, which takes a copy of the context and raises reminders from the task list.
  taskRoutes(app, ctx);
  boardRoutes(app, ctx);
  proactiveRoutes(app, { ...ctx, internalToken });
  errandRoutes(app, ctx, internalToken);
  routineRoutes(app, ctx);
  pushRoutes(app, ctx);
  actionRoutes(app, ctx);
  backupRoutes(app, ctx);
  webRoutes(app, ctx);
  modelRoutes(app, ctx);
  profileRoutes(app, ctx);
  skillRoutes(app, ctx);
  // Accounts that were here before a starter skill shipped get it now, once.
  await giveStartersToAll(db, { info: (msg) => app.log.info(msg) });

  return app;
}
