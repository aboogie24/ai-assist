import { NextResponse, type NextRequest } from 'next/server';

// Same-origin proxy to the API server. The browser only ever talks to the web app,
// so the session cookie is first-party and no CORS setup is needed, on localhost or on the LAN.
export const dynamic = 'force-dynamic';

// `accept` and `mcp-protocol-version` are for another assistant reading over MCP (/api/serve/mcp), which is refused without them.
const FORWARD = ['cookie', 'content-type', 'authorization', 'user-agent', 'range', 'accept', 'mcp-protocol-version'];

async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const api = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
  const { path } = await ctx.params;
  const url = `${api}/${path.map(encodeURIComponent).join('/')}${req.nextUrl.search}`;

  const headers = new Headers();
  for (const name of FORWARD) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  const forwardedFor = req.headers.get('x-forwarded-for');
  if (forwardedFor) headers.set('x-forwarded-for', forwardedFor);

  const hasBody = !['GET', 'HEAD'].includes(req.method);
  try {
    const upstream = await fetch(url, {
      method: req.method,
      headers,
      body: hasBody ? await req.arrayBuffer() : undefined,
      cache: 'no-store',
      // Redirects (Google sign-in coming back) are passed to the browser, not followed here.
      redirect: 'manual',
    });
    const out = new Headers();
    for (const name of ['content-type', 'content-disposition', 'cache-control', 'content-range', 'accept-ranges', 'content-length', 'location']) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }
    for (const c of upstream.headers.getSetCookie()) out.append('set-cookie', c);
    return new NextResponse(upstream.body, { status: upstream.status, headers: out });
  } catch {
    return NextResponse.json(
      { error: { code: 'server_unreachable', message: 'The web app could not reach the API server.' } },
      { status: 502 },
    );
  }
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
