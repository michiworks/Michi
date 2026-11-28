/** The read-only page preview's address: `?pagePreview=<page id>&workspace=<id>[&palette=<name>]`. */
export interface PagePreviewRoute {
  pageId: string;
  workspaceId: string;
  palette: string | null;
}

/**
 * The page preview an agent's browser opens from a preview_page link
 * (backend/src/services/pages/pagePreview.ts), or null for any other
 * address. index.tsx renders PagePreview alone for it, and PagePreview
 * names the tab itself, so the shell's tab status leaves it be.
 */
export function pagePreviewRoute(search: string): PagePreviewRoute | null {
  const params = new URLSearchParams(search);
  const pageId = params.get('pagePreview');
  const workspaceId = params.get('workspace');
  return pageId && workspaceId ? { pageId, workspaceId, palette: params.get('palette') } : null;
}
