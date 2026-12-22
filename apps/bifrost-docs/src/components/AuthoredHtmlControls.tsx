import { useDeferredValue, useEffect, useRef, useState } from "react";
import { Check, ClipboardPaste, CodeXml, Columns2, Eye, X } from "lucide-react";
import { EditorView, keymap, lineNumbers, placeholder } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { html } from "@codemirror/lang-html";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import "./authored-html-controls.css";

type Props = {
  mode: "paste" | "code";
  getSource: () => string;
  renderPreview: (html: string) => string | null;
  onInsert: (html: string) => boolean;
  onReplace: (html: string) => boolean;
  onClose: () => void;
};

const views = [
  { name: "Source", icon: CodeXml },
  { name: "Split", icon: Columns2 },
  { name: "Preview", icon: Eye },
] as const;

export function AuthoredHtmlControls({ mode, getSource, renderPreview, onInsert, onReplace, onClose }: Props) {
  const pasting = mode === "paste";
  const [original] = useState(() => pasting ? "" : getSource());
  const [draft, setDraft] = useState(original);
  const [applyFailed, setApplyFailed] = useState(false);
  const [view, setView] = useState<string>(() => window.matchMedia?.("(max-width: 640px)").matches ? "Source" : "Split");
  const host = useRef<HTMLDivElement>(null);
  const deferred = useDeferredValue(draft);
  const preview = deferred.trim() ? renderPreview(deferred) : "";
  const Icon = pasting ? ClipboardPaste : CodeXml;
  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      doc: original,
      extensions: [
        html(), lineNumbers(), EditorView.lineWrapping, history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        syntaxHighlighting(defaultHighlightStyle),
        EditorView.contentAttributes.of({ "aria-label": pasting ? "HTML to paste" : "Document HTML" }),
        placeholder("Paste your HTML here…"),
        EditorView.updateListener.of(update => {
          if (update.docChanged) {
            setDraft(update.state.doc.toString());
            setApplyFailed(false);
          }
        }),
      ],
    });
    editor.focus();
    return () => editor.destroy();
  }, [original, pasting]);

  function apply() {
    const applied = pasting ? onInsert(draft) : draft === original || onReplace(draft);
    if (applied) onClose();
    else setApplyFailed(true);
  }

  return <div className="html-workspace">
    <div className="html-bar">
      <strong><Icon size={16} />{pasting ? "Paste HTML" : "Code view"}</strong>
      <div className="html-views" role="group" aria-label="Editor layout">
        {views.map(({ name, icon: Layout }) => <button key={name} type="button" aria-pressed={view === name}
          onClick={() => setView(name)}><Layout size={14} />{name}</button>)}
      </div>
      <button type="button" aria-label="Cancel" title="Cancel" onClick={onClose}><X size={17} /></button>
    </div>
    {(applyFailed || preview === null) && <p role="alert">Could not read this HTML. Your document has been preserved.</p>}
    <div className="html-panes" data-view={view}>
      <div hidden={view === "Preview"} ref={host} className="html-code" />
      {view !== "Source" && (preview
        ? <div className="rich-content html-result" onClick={event => event.preventDefault()} aria-label="Article preview" dangerouslySetInnerHTML={{ __html: preview }} />
        : <div className="html-empty"><Eye size={22} />Your preview will appear here</div>)}
    </div>
    <div className="html-footer">
      <span>{draft.length.toLocaleString()} characters</span>
      <button type="button" onClick={onClose}>Cancel</button>
      <button type="button" className="html-apply" disabled={pasting && !draft.trim()} onClick={apply}>
        <Check size={15} />{pasting ? "Insert HTML" : "Done"}
      </button>
    </div>
  </div>;
}
