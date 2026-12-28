import React from 'react';
import type { CommandIcon } from '../../state/commands';
import {
  ArchiveIcon,
  BranchesIcon,
  ChatIcon,
  ClockIcon,
  CloseIcon,
  ExportIcon,
  FolderIcon,
  HomeIcon,
  type IconSize,
  ListChecksIcon,
  MapIcon,
  PagesIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SettingsIcon,
  ShieldIcon,
  SkillIcon,
  StopIcon,
  TerminalIcon,
  TrashIcon,
  UserIcon,
  UsersIcon,
  WeaveIcon,
  WorkspacesIcon,
} from './icons';
import { TemporaryChatGlyph } from './TemporaryChat';

const COMMAND_ICONS: Record<CommandIcon, (props: { size?: IconSize }) => React.ReactElement> = {
  home: HomeIcon,
  branches: BranchesIcon,
  map: MapIcon,
  // The rail's own icons for the areas it lists (AreaRail).
  bots: UsersIcon,
  pages: PagesIcon,
  tasks: ListChecksIcon,
  workspace: WorkspacesIcon,
  folder: FolderIcon,
  trash: TrashIcon,
  archive: ArchiveIcon,
  settings: SettingsIcon,
  profile: UserIcon,
  plus: PlusIcon,
  shield: ShieldIcon,
  weave: WeaveIcon,
  export: ExportIcon,
  close: CloseIcon,
  stop: StopIcon,
  pause: PauseIcon,
  play: PlayIcon,
  chat: ChatIcon,
  clock: ClockIcon,
  skill: SkillIcon,
  terminal: TerminalIcon,
  ghost: TemporaryChatGlyph,
};

/** What stands before a command palette row: a line icon that says what kind of thing it is (owner 2026-12-26). */
export function CommandGlyph({ name }: { name: CommandIcon }) {
  const Icon = COMMAND_ICONS[name];
  return <span className="michi-menu-glyph" aria-hidden="true"><Icon size="lg" /></span>;
}
