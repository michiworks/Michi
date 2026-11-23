import type { PageKind } from 'michi-shared';
import { CodeIcon, DocIcon, FileIcon, ImageIcon, LinkIcon, PagesIcon, type IconSize } from '../icons';

/** The line icon for what a page is (pageKindOf): where a page shows without its content. */
export function PageKindGlyph({ kind, size }: { kind: PageKind; size?: IconSize }) {
  switch (kind) {
    case 'html': return <CodeIcon size={size} aria-hidden="true" />;
    case 'markdown': return <DocIcon size={size} aria-hidden="true" />;
    case 'image': return <ImageIcon size={size} aria-hidden="true" />;
    case 'link': return <LinkIcon size={size} aria-hidden="true" />;
    case 'file': return <FileIcon size={size} aria-hidden="true" />;
    default: return <PagesIcon size={size} aria-hidden="true" />;
  }
}
