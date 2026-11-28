import { messagesPath } from './cases.mjs';

const pageLimits = [
  { limit: 15, maxBytes: 131072 }, { limit: 200, maxBytes: 524288 },
  { limit: 200, maxBytes: 1048576 }, { limit: 200, maxBytes: 2097152 }, { limit: 200 },
];

async function readPage(url, target, limits, signal) {
  const endpoint = new URL(messagesPath(target), url);
  endpoint.search = new URLSearchParams({ ...limits, toolCalls: 'lean' });
  const start = performance.now();
  const response = await fetch(endpoint, { signal });
  if (!response.ok) throw new Error(`Messages request failed with HTTP ${response.status}`);
  const body = Buffer.from(await response.arrayBuffer());
  return { ms: performance.now() - start, bytes: body.length, body };
}

export async function measureAPI(mode, url, cases, signal) {
  if (mode === 'api') {
    const timings = [];
    let bytes;
    for (let i = 0; i < 6; i++) {
      const result = await readPage(url, cases.big, pageLimits[3], signal);
      timings.push(result.ms);
      if (i === 0) bytes = result.bytes;
    }
    return { coldMs: timings[0], warmMs: timings.slice(1), bytes };
  }
  const rows = [];
  for (const name of ['big', 'control']) {
    for (const limits of pageLimits) {
      const timings = [];
      let result;
      for (let i = 0; i < 3; i++) {
        result = await readPage(url, cases[name], limits, signal);
        timings.push(result.ms);
      }
      const { pages } = JSON.parse(result.body);
      rows.push({ case: name, ...limits, timings, bytes: result.bytes,
        partialNodes: pages.filter(page => page.before).length, nodes: pages.length });
    }
  }
  return rows;
}
