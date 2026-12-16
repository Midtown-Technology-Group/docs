import { useState } from "react";
import { looksLikeHtml } from "@/lib/document-content";
import { BfTextarea } from "./bifrost/BfField";
import { RichEditor } from "./RichEditor";

function asHtml(value: string) {
  if (!value || looksLikeHtml(value)) return value;
  const paragraph = document.createElement("p");
  paragraph.textContent = value;
  return paragraph.outerHTML.replace(/\r?\n/g, "<br>");
}

export function RichField({ label, value, organizationId, onChange, error, rich = false }: {
  label: string; value: string; organizationId: string; onChange: (value: string) => void; error?: string; rich?: boolean;
}) {
  const [formatted, setFormatted] = useState(() => rich || looksLikeHtml(value));
  return <div className="docs-rich-field">
    {formatted ? <>
      <RichEditor label={label} organizationId={organizationId} value={asHtml(value)}
        onChange={html => {
          onChange(/^([\s\u00a0]|&nbsp;|<\/?(?:p|br|strong|em)>)*$/i.test(html) ? "" : html);
        }} />
      {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
    </> : <>
      <BfTextarea label={label} value={value} error={error} onChange={event => onChange(event.target.value)} />
      <button type="button" className="text-sm text-primary hover:underline" onClick={() => setFormatted(true)}>Use rich text</button>
    </>}
  </div>;
}
