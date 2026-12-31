import "./components.css";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useId, useRef, useLayoutEffect } from "react";

export function BfDialog({ drawer, headerActions, onDismiss, open, onOpenChange, title, description, children, footer }: { drawer?: boolean; headerActions?: ReactNode; onDismiss?: () => void; open: boolean; onOpenChange: (open: boolean) => void; title: string; description?: string; children: ReactNode; footer?: ReactNode }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  // A removed modal skips the native close algorithm and loses keyboard focus.
  useLayoutEffect(() => {
    if (!open || !drawer) return;
    const trigger = document.activeElement;
    return () => {
      if (trigger instanceof HTMLElement) queueMicrotask(() => {
        if (trigger.isConnected && document.activeElement === document.body) trigger.focus({ preventScroll: true });
      });
    };
  }, [open, drawer]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog ref={dialogRef} className={drawer ? "bds-dialog bds-drawer" : "bds-dialog"} aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined} onCancel={(event) => { if (event.target !== event.currentTarget) return; /* a nested dialog closes only itself */ event.preventDefault(); onOpenChange(false); }} onClose={(event) => { if (event.target === event.currentTarget) onOpenChange(false); }} onClick={(event) => { if (event.target === event.currentTarget) onOpenChange(false); }}>
      <div className="bds-dialog__surface">
        <header><div><h3 id={titleId}>{title}</h3>{description && <p id={descriptionId}>{description}</p>}</div>{headerActions}<button type="button" aria-label={drawer ? "Close drawer" : "Close dialog"} onClick={onDismiss ?? (() => onOpenChange(false))}><X size={18} /></button></header>
        <div className="bds-dialog__body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </dialog>
  );
}
