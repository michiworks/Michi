import type { ReactNode, RefAttributes, RefObject } from 'react';
import type { ComposerShellHandle, ComposerShellProps } from './ComposerShell';

/**
 * What a pane gives a composer drawn in place of its own (TPane `composer`).
 * Every part is the pane's: the draft and what brings it back, files, the
 * queue, sending and Stop, so the other composer only lays them out.
 */
export interface PaneComposerParts {
  /** For the ComposerShell around the parts; the pane measures it through `ref`. */
  shell: Pick<ComposerShellProps, 'onInputActivity' | 'position' | 'contentMaxWidth' | 'dragHover' | 'toolbarRef' | 'recededSurface' | 'onKeyboardLift'
    | 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop' | 'preBlocks'> & RefAttributes<ComposerShellHandle>;
  field: (placeholder: string) => ReactNode;
  /** Send, or Stop while a reply runs and nothing is typed. */
  actions: ReactNode;
  /** Absent where the conversation takes no files. */
  onAttach?: () => void;
  /** Stops the reply; absent while none runs. */
  onStop?: () => void;
  /** Set by a composer that keeps files of its own: those dropped anywhere on the pane go to it. */
  dropRef: RefObject<((files: File[]) => void) | null>;
}
