import { filePreviewKind } from '../../lib/filePreviewKind';
import type { PaneItemKind } from '../../state/paneItems';
import { DiffIcon, DocIcon, FileCodeIcon, FileIcon, FolderOpenIcon, GlobeIcon, ImageIcon, PagesIcon, PlusIcon, TerminalIcon, WorkflowIcon, type IconComponent } from './icons';

/** A pane that is not a conversation has one grey mark before its title: what it is (owner 2027-01-01). The dot is a conversation's, and says what it does. */
const KIND_ICON: Record<PaneItemKind, IconComponent> = {
  launcher: PlusIcon,
  files: FolderOpenIcon,
  review: DiffIcon,
  file: FileIcon,
  diff: DiffIcon,
  terminal: TerminalIcon,
  browser: GlobeIcon,
  page: PagesIcon,
  'workflow-run': WorkflowIcon,
};

/** What a file is, by its name: an image, a document to read, or code. */
function fileIcon(name: string): IconComponent {
  const kind = filePreviewKind(name);
  return kind === 'image' ? ImageIcon : kind === 'markdown' || kind === 'pdf' ? DocIcon : FileCodeIcon;
}

export function isPaneItemKind(kind: string): kind is PaneItemKind {
  return Object.hasOwn(KIND_ICON, kind);
}

export function PaneKindIcon({ kind, fileName }: { kind: PaneItemKind; fileName?: string }) {
  const Icon = kind === 'file' && fileName ? fileIcon(fileName) : KIND_ICON[kind];
  return <Icon className="pane-kind-icon" />;
}
