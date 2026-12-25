/** Iframe navigations have no Origin header. Keep local dev requests same-site for the API guard. */
export function sandboxUrl(apiBase: string, rendererUrl: string, path: string): string {
  const src = `${apiBase}/${path}`;
  const backend = new URL(src, rendererUrl);
  const renderer = new URL(rendererUrl);
  const localHosts = new Set(['localhost', '127.0.0.1']);
  if (backend.protocol === renderer.protocol && backend.hostname !== renderer.hostname
    && localHosts.has(backend.hostname) && localHosts.has(renderer.hostname)) {
    backend.hostname = renderer.hostname;
    return backend.href;
  }
  return src;
}
