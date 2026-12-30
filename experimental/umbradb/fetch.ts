// A `fetch` for UmbraDB's provider that retries reads. UmbraDB's own provider sends each request once, so one dropped
// connection while Midnight.js waits for a deploy fails the deploy after it reached the chain.

import { writeFileSync } from 'node:fs';

const RETRY_STATUS = new Set([502, 503, 504]);
const DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000, 16_000];

/** What the retries hid, so a run can report it. */
export const fetchStats = { requests: 0, retries: 0, reasons: {} as Record<string, number> };

/** Kept in the file MIDNIGHT_UMBRADB_STATS names, on every change: a test worker can end without an exit hook. */
const save = () => {
  const file = process.env['MIDNIGHT_UMBRADB_STATS'];
  if (file) writeFileSync(file, JSON.stringify(fetchStats));
};

export async function retryingFetch(input: string, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? 'GET').toUpperCase();
  fetchStats.requests += 1;
  save();
  for (let attempt = 0; ; attempt += 1) {
    const last = method !== 'GET' || attempt >= DELAYS_MS.length || init?.signal?.aborted === true;
    let reason: string;
    try {
      const res = await fetch(input, init);
      if (last || !RETRY_STATUS.has(res.status)) return res;
      // 503 no-committed-height is an answer the provider reads, not a failure.
      if (res.status === 503 && (await res.clone().text()).includes('no-committed-height')) return res;
      reason = String(res.status);
    } catch (error) {
      if (last) throw error;
      reason = (error as { cause?: { code?: string } }).cause?.code ?? String(error);
    }
    fetchStats.retries += 1;
    fetchStats.reasons[reason] = (fetchStats.reasons[reason] ?? 0) + 1;
    save();
    await new Promise((resolve) => setTimeout(resolve, DELAYS_MS[attempt]));
  }
}
