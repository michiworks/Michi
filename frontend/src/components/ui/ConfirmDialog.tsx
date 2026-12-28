import React from 'react';
import { ModalShell } from './ModalShell';
import { Button } from './controls';
import './FormRows.css';

/**
 * Themed replacement for the jarring native `window.confirm()` used across the
 * app for destructive actions (delete workspace, empty trash, move to trash,
 * clear API key, hard-reset update). Rendered once near the app root; call
 * sites open it via the imperative `confirmDialog()` promise below so even
 * non-React helpers (lib/*ContextMenu.ts) can use it without prop-threading.
 */
export interface ConfirmOptions {
  /** The question: 'Delete “Notes”?'. It names the dialog. */
  title: string;
  /** What follows from saying yes, in a sentence, not the question again. Newlines are preserved. */
  message: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Destructive styling (danger-filled confirm button). Default true. */
  danger?: boolean;
}

type PendingConfirm = ConfirmOptions & { resolve: (ok: boolean) => void };

let openConfirm: ((opts: ConfirmOptions) => Promise<boolean>) | null = null;

/**
 * Imperatively open the themed confirm dialog. Resolves true on confirm, false
 * on cancel / dismiss. Falls back to `window.confirm` if the provider isn't
 * mounted (e.g. in a unit test) so callers never hang.
 */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  if (openConfirm) return openConfirm(opts);
  return Promise.resolve(window.confirm(typeof opts.message === 'string' ? `${opts.title}\n\n${opts.message}` : opts.title));
}

/** Mount once (App root). Registers the imperative `confirmDialog` handler. */
export function ConfirmDialogHost() {
  const [pending, setPending] = React.useState<PendingConfirm | null>(null);
  // The live pending confirm, mirrored in a ref so open/close can settle the
  // previous promise WITHOUT doing side effects inside a state updater (which
  // React StrictMode double-invokes in dev).
  const pendingRef = React.useRef<PendingConfirm | null>(null);
  pendingRef.current = pending;

  React.useEffect(() => {
    openConfirm = (opts) =>
      new Promise<boolean>((resolve) => {
        // If a confirm is somehow already open, resolve it as cancelled so its
        // caller's promise never hangs, then show the new one.
        pendingRef.current?.resolve(false);
        setPending({ ...opts, resolve });
      });
    return () => {
      openConfirm = null;
      // Host unmounting with a confirm still open → resolve false so no await hangs.
      pendingRef.current?.resolve(false);
    };
  }, []);

  const close = React.useCallback((ok: boolean) => {
    pendingRef.current?.resolve(ok);
    setPending(null);
  }, []);

  return (
    <ModalShell
      open={!!pending}
      onClose={() => close(false)}
      title={pending?.title}
      closeControl="none"
      width={400}
      captureEscape
    >
      <div
        style={{
          padding: '8px 20px 0',
          fontFamily: 'var(--ui-font)',
          fontSize: 'var(--fs-lg)',
          color: 'var(--term-mid)',
          lineHeight: 1.5,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
        }}
      >
        {pending?.message}
      </div>
      <div className="ui-dialog-footer">
        <Button variant="ghost" onClick={() => close(false)}>
          {pending?.cancelLabel ?? 'Cancel'}
        </Button>
        <Button variant="primary" danger={pending?.danger !== false} onClick={() => close(true)}>
          {pending?.confirmLabel ?? 'Confirm'}
        </Button>
      </div>
    </ModalShell>
  );
}
