import { blindTerms, isSealed, openTextStrict, openTextWith, sealText } from './atrest.ts';
import { seal, unseal } from './connectors.ts';
import type { Sql } from './db/index.ts';

/**
 * Run once at start, after the key is loaded and before anything is served.
 *
 * 1. Checks the key against what is already encrypted. A wrong key stops the server: carrying on would show
 *    placeholders in place of memories, and the next edit or merge could save one over the real text.
 * 2. Encrypts whatever is still stored plain: rows from before this was built, or written by an older build.
 *    Safe to run every start; it only touches rows that need it.
 *
 * Raw SQL on purpose: the query builder decrypts these columns as it reads them, and here the stored form is wanted.
 */
export async function prepareAtRest(sql: Sql, log: { info: (msg: string) => void }, keys: { key: Buffer; oldKey: Buffer | null }): Promise<void> {
  const samples = await sql<{ v: string }[]>`
    (select text as v from facts where text like 'enc:v1:%' limit 3)
    union all (select text as v from items where text like 'enc:v1:%' limit 3)`;
  const opens = (open: (v: string) => string) => samples.every(({ v }) => { try { open(v); return true; } catch { return false; } });
  if (!opens(openTextStrict)) {
    // The one change of key that can be followed: SECRETS_KEY was set on a server that had been using the key it
    // made for itself. That old key is still on disk, so everything is moved to the new one, all or nothing.
    const old = keys.oldKey;
    if (!old || !opens((v) => openTextWith(old, v))) {
      throw new Error('SECRETS_KEY does not match the key the memories in this database were encrypted with. Start the server with the original key. Nothing has been changed.');
    }
    let moved = 0;
    await sql.begin(async (tx) => {
      for (const r of await tx<{ id: string; text: string }[]>`select id, text from facts where text like 'enc:v1:%'`) {
        await tx`update facts set text = ${sealText(openTextWith(old, r.text))} where id = ${r.id}`;
        moved += 1;
      }
      for (const r of await tx<{ id: string; previous_text: string }[]>`select id, previous_text from fact_history where previous_text like 'enc:v1:%'`) {
        await tx`update fact_history set previous_text = ${sealText(openTextWith(old, r.previous_text))} where id = ${r.id}`;
        moved += 1;
      }
      for (const r of await tx<{ id: string; title: string; text: string }[]>`select id, title, text from items where text like 'enc:v1:%' or title like 'enc:v1:%'`) {
        const title = openTextWith(old, r.title);
        const text = openTextWith(old, r.text);
        await tx`update items set title = ${sealText(title)}, text = ${sealText(text)}, terms = ${blindTerms(`${title}\n${text}`)} where id = ${r.id}`;
        moved += 1;
      }
      for (const r of await tx<{ id: string; text: string }[]>`select id, text from tasks where text like 'enc:v1:%'`) {
        await tx`update tasks set text = ${sealText(openTextWith(old, r.text))} where id = ${r.id}`;
        moved += 1;
      }
      for (const r of await tx<{ id: string; token: string }[]>`select id, token from mcp_servers where token like 'enc:v1:%'`) {
        await tx`update mcp_servers set token = ${sealText(openTextWith(old, r.token))} where id = ${r.id}`;
        moved += 1;
      }
    });
    log.info(`encryption at rest: SECRETS_KEY is new; ${moved} rows moved to it from the key this server had made for itself`);
  }

  // Connection tokens are sealed with the same key. If SECRETS_KEY was just set, move them too, so nothing has to be reconnected.
  if (keys.oldKey) {
    const old = keys.oldKey;
    for (const c of await sql<{ id: string; secret: string }[]>`select id, secret from connectors where secret is not null`) {
      try {
        unseal(keys.key, c.secret);
      } catch {
        try {
          await sql`update connectors set secret = ${seal(keys.key, unseal(old, c.secret))} where id = ${c.id}`;
          log.info('encryption at rest: a connection\'s tokens were moved to SECRETS_KEY');
        } catch {
          // Sealed with neither key: left alone. That connection will ask to be reconnected, as before.
        }
      }
    }
  }

  let done = 0;
  for (;;) {
    const rows = await sql<{ id: string; text: string }[]>`select id, text from facts where text not like 'enc:v1:%' limit 500`;
    if (rows.length === 0) break;
    await sql.begin(async (tx) => {
      for (const r of rows) await tx`update facts set text = ${sealText(r.text)} where id = ${r.id}`;
    });
    done += rows.length;
  }
  for (;;) {
    const rows = await sql<{ id: string; previous_text: string }[]>`select id, previous_text from fact_history where previous_text is not null and previous_text not like 'enc:v1:%' limit 500`;
    if (rows.length === 0) break;
    await sql.begin(async (tx) => {
      for (const r of rows) await tx`update fact_history set previous_text = ${sealText(r.previous_text)} where id = ${r.id}`;
    });
    done += rows.length;
  }
  // Private items: encrypt title and text, and build the word index that lets them still be found.
  for (;;) {
    const rows = await sql<{ id: string; title: string; text: string }[]>`select id, title, text from items where sensitivity = 'private' and (text not like 'enc:v1:%' or title not like 'enc:v1:%' or terms is null) limit 200`;
    if (rows.length === 0) break;
    await sql.begin(async (tx) => {
      for (const r of rows) {
        const title = isSealed(r.title) ? openTextStrict(r.title) : r.title;
        const text = isSealed(r.text) ? openTextStrict(r.text) : r.text;
        await tx`update items set title = ${sealText(title)}, text = ${sealText(text)}, terms = ${blindTerms(`${title}\n${text}`)} where id = ${r.id}`;
      }
    });
    done += rows.length;
  }
  // A normal item left encrypted (re-tagged by an older build): back to plain, so it can be searched as text.
  for (;;) {
    const rows = await sql<{ id: string; title: string; text: string }[]>`select id, title, text from items where sensitivity = 'normal' and (text like 'enc:v1:%' or title like 'enc:v1:%' or terms is not null) limit 200`;
    if (rows.length === 0) break;
    await sql.begin(async (tx) => {
      for (const r of rows) await tx`update items set title = ${openTextStrict(r.title)}, text = ${openTextStrict(r.text)}, terms = null where id = ${r.id}`;
    });
    done += rows.length;
  }
  if (done > 0) log.info(`encryption at rest: ${done} rows brought into line`);
}
