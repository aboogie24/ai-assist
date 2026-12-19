import { VENDOR_NAMES, vendorOf, type Vendor } from './policy.ts';
import { ProviderError, type JsonRequest, type JsonResult, type Provider, type StreamRequest, type StreamResult } from './provider.ts';

/**
 * Several vendors behind one door: each call goes to the vendor its model belongs to, and the result says which
 * one answered so the ledger can record it. A model whose name is in no known shape goes to Anthropic.
 */
export function createVendors(parts: Partial<Record<Vendor, Provider>>): Provider | null {
  const names = Object.keys(parts) as Vendor[];
  if (!names.length) return null;
  const pick = (model: string): Provider => {
    const vendor = vendorOf(model) ?? 'anthropic';
    const found = parts[vendor];
    if (!found) throw new ProviderError(vendor === 'local' ? `${model} is a local model and this server has no local model server set (OLLAMA_URL). Choose another model under Me.` : `${model} is a ${VENDOR_NAMES[vendor]} model and this server has no ${VENDOR_NAMES[vendor]} key. Choose another model under Me, or add the key to the server's settings.`);
    return found;
  };
  return {
    name: parts.anthropic ? 'anthropic' : names[0]!,
    async stream(req: StreamRequest): Promise<StreamResult> {
      const provider = pick(req.model);
      return { ...(await provider.stream(req)), provider: provider.name };
    },
    async json<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
      const provider = pick(req.model);
      return { ...(await provider.json(req)), provider: provider.name };
    },
  };
}
