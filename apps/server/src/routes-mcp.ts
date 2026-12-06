import type { McpPage, McpServerInfo } from '@ai-assist/core';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ToolPayload } from './actions.ts';
import { SourceError } from './connectors.ts';
import { mcpServers } from './db/schema.ts';
import { HttpError, type Ctx, type ReplyTools } from './http.ts';
import { levelOf, offered, ranOnPrivate, toolsBlock, type McpTool, type ToolLevel, type Usable } from './mcp.ts';

/**
 * Me → Connections: the MCP servers named in the environment, and which of their tools she may use.
 * Every tool starts off. One the server marks read-only can be set to run freely; any other can only be set to
 * ask first, which turns her call into a card the owner confirms.
 */
export function mcpRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, env } = ctx;
  const mcp = ctx.mcp;

  const host = (url: string) => {
    try {
      return new URL(url).host;
    } catch {
      return '';
    }
  };
  const chosen = async (userId: string) => new Map((await db.select().from(mcpServers).where(eq(mcpServers.userId, userId))).map((r) => [r.name, r]));
  const listed = async (name: string): Promise<{ tools: McpTool[]; problem: string | null }> => {
    try {
      return { tools: await mcp!.list(name), problem: null };
    } catch (err) {
      return { tools: [], problem: err instanceof SourceError ? err.message : `${name} could not be reached.` };
    }
  };

  async function page(userId: string): Promise<McpPage> {
    if (!mcp) return { servers: [], maxCalls: env.mcpMaxCalls };
    const rows = await chosen(userId);
    const servers: McpServerInfo[] = await Promise.all(
      mcp.servers.map(async (s) => {
        const row = rows.get(s.name);
        const { tools, problem } = await listed(s.name);
        return {
          name: s.name,
          host: host(s.url),
          hasToken: mcp.hasToken(s.name),
          trusted: row?.trusted ?? false,
          private: row?.private ?? false,
          problem,
          tools: tools.map((t) => ({ name: t.name, description: t.description.slice(0, 400), readOnly: t.readOnly, destructive: t.destructive, level: levelOf(t, row?.tools[t.name]) })),
        };
      }),
    );
    return { servers, maxCalls: env.mcpMaxCalls };
  }

  app.get('/mcp', async (req): Promise<McpPage> => page((await ctx.requireUser(req)).id));

  const Patch = z.object({ trusted: z.boolean().optional(), private: z.boolean().optional(), tools: z.record(z.string().min(1).max(200), z.enum(['off', 'read', 'ask'])).optional() }).strict();
  app.put<{ Params: { name: string } }>('/mcp/:name', async (req): Promise<McpPage> => {
    const user = await ctx.requireUser(req);
    const name = req.params.name;
    if (!mcp?.servers.some((s) => s.name === name)) throw new HttpError(404, 'not_found', 'No such MCP server.');
    const patch = Patch.parse(req.body);
    const [row] = await db.select().from(mcpServers).where(and(eq(mcpServers.userId, user.id), eq(mcpServers.name, name))).limit(1);
    const tools: Record<string, 'read' | 'ask'> = { ...(row?.tools ?? {}) };
    if (patch.tools) {
      // Checked against what the server offers now: a tool it does not have cannot be switched on, and one that
      // is not marked read-only cannot be set to run without asking.
      const { tools: offeredNow, problem } = await listed(name);
      if (problem) throw new HttpError(502, 'unreachable', problem);
      const byName = new Map(offeredNow.map((t) => [t.name, t]));
      for (const [tool, level] of Object.entries(patch.tools)) {
        const known = byName.get(tool);
        if (!known) throw new HttpError(400, 'unknown_tool', `${name} has no tool called ${tool}.`);
        if (level === 'read' && !known.readOnly) throw new HttpError(400, 'must_ask', `${tool} changes something, so it can only be set to ask first.`);
        if (level === 'off') delete tools[tool];
        else tools[tool] = level;
      }
    }
    const values = { tools, trusted: patch.trusted ?? row?.trusted ?? false, private: patch.private ?? row?.private ?? false, updatedAt: new Date() };
    if (row) await db.update(mcpServers).set(values).where(eq(mcpServers.id, row.id));
    else await db.insert(mcpServers).values({ userId: user.id, name, ...values });
    return page(user.id);
  });

  if (!mcp) return;

  /** Every tool the owner switched on, per server, with servers that could not be reached named separately. */
  async function usable(userId: string, privateIncluded: boolean): Promise<{ usable: Usable[]; servers: string[]; unreachable: string[]; private: Set<string> }> {
    const rows = await chosen(userId);
    const out: Usable[] = [];
    const servers: string[] = [];
    const unreachable: string[] = [];
    const marked = new Set<string>();
    for (const s of mcp!.servers) {
      const row = rows.get(s.name);
      if (!row || Object.keys(row.tools).length === 0) continue;
      // A reply that includes private memories could pass them on in a tool's inputs, so only the owner's own servers take part.
      if (privateIncluded && !row.trusted) continue;
      const { tools, problem } = await listed(s.name);
      if (problem) {
        unreachable.push(s.name);
        continue;
      }
      let any = false;
      for (const t of tools) {
        const level = levelOf(t, row.tools[t.name]);
        if (level === 'off') continue;
        out.push({ server: s.name, tool: t, level });
        any = true;
      }
      if (any) servers.push(s.name);
      if (any && row.private) marked.add(s.name);
    }
    return { usable: out, servers, unreachable, private: marked };
  }

  ctx.tools = {
    async forReply(userId, opts) {
      const found = await usable(userId, opts.privateIncluded);
      if (found.usable.length === 0 && found.unreachable.length === 0) return null;
      const { tools, byId } = offered(found.usable);
      const log: { server: string; tool: string; ran: boolean }[] = [];
      let proposal: ToolPayload | null = null;
      const reply: ReplyTools = {
        tools,
        prompt: tools.length
          ? toolsBlock({ servers: found.servers, unreachable: found.unreachable, maxCalls: env.mcpMaxCalls, asks: found.usable.some((u) => u.level === 'ask') })
          : `Outside tools: ${found.unreachable.join(', ')} could not be reached just now, so you have no tools from there in this reply. Say so if they ask for something that needs it.`,
        async onTool(call) {
          const u = byId.get(call.name);
          if (!u) return { text: 'There is no such tool.', isError: true };
          if (log.length >= env.mcpMaxCalls) return { text: `Not run: you have used all ${env.mcpMaxCalls} tool calls allowed in one reply. Answer with what you have.`, isError: true };
          const input = call.input && typeof call.input === 'object' && !Array.isArray(call.input) ? (call.input as Record<string, unknown>) : {};
          if (u.level === 'ask') {
            if (proposal) return { text: 'Not run: only one change can be put to the owner in a reply. Tell them about the first; they can ask for the next afterwards.', isError: true };
            const read = ToolPayload.safeParse({ server: u.server, tool: u.tool.name, input });
            if (!read.success) return { text: 'Not run: those inputs are too long to put in front of the owner.', isError: true };
            proposal = read.data;
            log.push({ server: u.server, tool: u.tool.name, ran: false });
            opts.onStep?.({ server: u.server, tool: u.tool.name, asks: true });
            return { text: 'Not run yet. This tool changes something, so the owner has been shown a card with exactly these inputs and must press Confirm. Tell them what you are proposing and why; do not say it is done.' };
          }
          log.push({ server: u.server, tool: u.tool.name, ran: true });
          opts.onStep?.({ server: u.server, tool: u.tool.name, asks: false });
          try {
            return await mcp!.call(u.server, u.tool.name, input);
          } catch (err) {
            if (!(err instanceof SourceError)) app.log.warn({ err, server: u.server, tool: u.tool.name }, 'an MCP tool call failed');
            return { text: err instanceof SourceError ? err.message : `${u.server} did not answer.`, isError: true };
          }
        },
        proposed: () => proposal,
        log: () => log,
        privateUsed: () => ranOnPrivate(log, found.private),
      };
      return reply;
    },

    async summary(userId) {
      try {
        const found = await usable(userId, false);
        const byServer = new Map<string, string[]>();
        for (const u of found.usable) byServer.set(u.server, [...(byServer.get(u.server) ?? []), u.tool.name]);
        // Names only, and not too many: this goes to the small routing model with every message.
        return [...byServer].map(([server, names]) => `${server}: ${names.slice(0, 15).join(', ')}${names.length > 15 ? ', …' : ''}`.slice(0, 400)).slice(0, 12);
      } catch (err) {
        app.log.warn({ err }, 'could not list outside tools for routing');
        return [];
      }
    },

    async run(userId, payload) {
      // Checked again at the moment of running: the owner may have switched the tool off since it was proposed.
      const [row] = await db.select().from(mcpServers).where(and(eq(mcpServers.userId, userId), eq(mcpServers.name, payload.server))).limit(1);
      if (!mcp!.servers.some((s) => s.name === payload.server)) throw new SourceError(`${payload.server} is no longer connected.`);
      const tool = (await mcp!.list(payload.server)).find((t) => t.name === payload.tool);
      if (!tool) throw new SourceError(`${payload.server} no longer has a tool called ${payload.tool}.`);
      if (levelOf(tool, row?.tools[payload.tool] as ToolLevel | undefined) === 'off') throw new SourceError(`${payload.tool} is switched off now. Turn it back on under Me → Connections and ask me again.`);
      const answer = await mcp!.call(payload.server, payload.tool, payload.input);
      if (answer.isError) throw new SourceError(`${payload.server} said it failed: ${answer.text.slice(0, 600)}`);
      return { text: answer.text };
    },
  };
}
