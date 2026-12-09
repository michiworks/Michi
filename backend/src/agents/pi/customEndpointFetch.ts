import dns from 'node:dns';
import { isIP } from 'node:net';
import { Agent } from 'undici';
import { isBlockedAddress, normalizeHostname } from '../../services/webFetch/addressPolicy';
import { checkFetchUrl } from '../../services/webFetch/safeRequest';

// Validate the actual socket lookup. Looking up the host separately before
// handing its name to fetch would let another DNS answer change the destination.
const publicDispatcher = new Agent({ connect: { lookup(host, options, callback) {
  dns.lookup(host, { all: true }, (err, addresses) => {
    if (err || !addresses.length || addresses.some(({ address }) => isBlockedAddress(address))) {
      callback(err ?? new Error('Cloud endpoints require a public address.'), '', 0);
    } else if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
} } });

/** A credentialed SDK or catalog request goes only to the configured resource. */
export function customEndpointFetch(baseUrl: string, resource: 'models' | 'chat/completions'): typeof fetch {
  const expected = `${baseUrl}/${resource}`;
  return (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== expected) throw new Error('The provider request does not match the configured endpoint.');
    const cloud = process.env.MICHI_CLOUD === '1';
    if (cloud) {
      const target = checkFetchUrl(url);
      const host = normalizeHostname(target.hostname);
      if (target.protocol !== 'https:' || (isIP(host) && isBlockedAddress(host))) throw new Error('Cloud endpoints require a public HTTPS address.');
    }
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    // The OpenAI SDK can add its own account metadata from the server environment.
    headers.delete('openai-organization');
    headers.delete('openai-project');
    return fetch(input, { ...init, headers, redirect: 'error', ...(cloud ? { dispatcher: publicDispatcher } : {}) });
  };
}
