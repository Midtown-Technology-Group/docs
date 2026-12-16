import { useEffect, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, Loader2, X } from "lucide-react";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfDialog } from "@/components/bifrost/BfDialog";
import "./DocumentEditorShell.css";

/** Full-width, in-place writing surface shared by "edit" and "new draft". */
export function DocumentEditorShell({ heading, title, onTitleChange, properties, editor, notices, dirty, saving, htmlOpen = false, imageBusy = false, saveLabel, onSave, onCancel }: {
  heading: string; title: string; onTitleChange: (value: string) => void; properties?: ReactNode; editor: ReactNode; notices?: ReactNode;
  dirty: boolean; saving: boolean; htmlOpen?: boolean; imageBusy?: boolean; saveLabel: string; onSave: () => void; onCancel: () => void;
}) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const save = useRef(onSave); save.current = onSave;
  const cancelRequested = () => { if (dirty) setConfirmDiscard(true); else onCancel(); };
  const cancelRef = useRef(cancelRequested); cancelRef.current = cancelRequested;
  const savingRef = useRef(saving); savingRef.current = saving;
  const guardNavigation = dirty || htmlOpen;
  const DISCARD = "Discard your unsaved changes to this document?";

  // In-app links do not fire beforeunload; confirm before leaving with unsaved edits.
  useEffect(() => {
    if (!guardNavigation) return;
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target instanceof Element ? event.target.closest("a[href]") : null) as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || anchor.closest(".wiki-editor")) return;
      if (!window.confirm(DISCARD)) { event.preventDefault(); event.stopPropagation(); }
    };
    // Back/forward: hold a same-URL history entry so the first Back can be confirmed.
    history.pushState({ ...(history.state ?? {}), wikiEditorGuard: true }, "", window.location.href);
    const onPop = () => {
      if (window.confirm(DISCARD)) { window.removeEventListener("popstate", onPop); history.back(); }
      else history.pushState({ ...(history.state ?? {}), wikiEditorGuard: true }, "", window.location.href);
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPop);
    return () => { document.removeEventListener("click", onClick, true); window.removeEventListener("popstate", onPop); };
  }, [guardNavigation]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); if (!saving && !imageBusy && !htmlOpen) save.current(); }
      else if (event.key === "Escape" && !htmlOpen && !event.defaultPrevented && !savingRef.current && !document.querySelector("dialog[open], [role='dialog']")) { cancelRef.current(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saving, imageBusy, htmlOpen]);
  useEffect(() => {
    if (!guardNavigation) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [guardNavigation]);
  useEffect(() => {
    const node = titleRef.current; if (!node) return;
    node.style.height = "auto"; node.style.height = `${node.scrollHeight}px`;
  }, [title]);

  return <div className="wiki-editor">
    <div className="wiki-editor__bar" role="toolbar" aria-label="Editing">
      <span className="wiki-editor__status"><span className={`wiki-editor__dot${dirty ? " is-dirty" : ""}`} aria-hidden="true" />{heading}{dirty ? " · Unsaved changes" : ""}</span>
      <span className="wiki-editor__hint">{htmlOpen ? "Finish editing HTML to save" : "⌘/Ctrl + S to save"}</span>
      <div className="wiki-editor__buttons">
        <BfButton variant="secondary" disabled={saving || htmlOpen} icon={<X size={15} />} onClick={cancelRequested}>Cancel</BfButton>
        <BfButton disabled={saving || imageBusy || htmlOpen} icon={saving || imageBusy ? <Loader2 className="spin" size={15} /> : <CheckCircle2 size={15} />} onClick={onSave}>{saving ? "Saving…" : imageBusy ? "Adding images…" : saveLabel}</BfButton>
      </div>
    </div>
    {notices}
    <label className="sr-only" htmlFor="wiki-editor-title">Title</label>
    <textarea id="wiki-editor-title" ref={titleRef} rows={1} className="wiki-editor__title" placeholder="Untitled" value={title} maxLength={300} onChange={event => onTitleChange(event.target.value.replace(/\n/g, " "))} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); (document.querySelector(".wiki-editor .ProseMirror") as HTMLElement | null)?.focus(); } }} />
    {properties && <div className="wiki-editor__properties">{properties}</div>}
    <div className="wiki-editor__surface">{editor}</div>
    {confirmDiscard && <BfDialog open onOpenChange={open => { if (!open) setConfirmDiscard(false); }} title="Discard your changes?" description="Your unsaved edits to this document will be lost."
      footer={<><BfButton variant="secondary" onClick={() => setConfirmDiscard(false)}>Keep editing</BfButton><BfButton variant="danger" onClick={() => { setConfirmDiscard(false); onCancel(); }}>Discard changes</BfButton></>}>
      <p className="empty-copy">Choose “Keep editing” to return to the document.</p>
    </BfDialog>}
  </div>;
}
