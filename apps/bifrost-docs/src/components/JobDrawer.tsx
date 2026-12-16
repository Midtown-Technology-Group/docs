import { useEffect, useState, type ReactNode } from "react";
import "./JobDrawer.css";
import type { BfDataColumn } from "./bifrost/BfDataTable";
import { BfDialog } from "./bifrost/BfDialog";

export function JobDrawer<Job>({ job, columns, title, close, children, headerActions }: {
  job: Job; columns: BfDataColumn<Job>[]; title: string; close: () => void; children?: ReactNode; headerActions?: ReactNode;
}) {
  return <BfDialog drawer open title={title} onOpenChange={open => { if (!open) close(); }}
    headerActions={headerActions} footer={columns.find(column => column.id === "actions")?.cell?.(job)}>
    <div className="job-drawer">
      <dl className="job-drawer__details">
        {columns.filter(column => column.id !== "actions").map(column =>
          <div key={column.id} data-field={column.id}>
            <dt>{column.header}</dt>
            <dd>{column.cell?.(job)}</dd>
          </div>)}
      </dl>
      {children}
    </div>
  </BfDialog>;
}

// Keep the printable layout in downloads. The drawer already frames the preview.
const previewStyle = `<style media="screen">
  .toolbar { display: none; }
  body { background: var(--paper); }
  main { padding: 0; margin: 0 auto; }
  .sheet { padding: 24px; margin: 0; border: 0; border-radius: 0; }
  .sheet + .sheet { border-top: 1px solid var(--line); }
  .title-page { min-height: 0; gap: 6px; }
  .title-page h1 { font-size: 24px; }
  .title-page .kicker, .toc a { color: #00777c; }
  .title-page .notice { margin-top: 4px; }
  .title-page ul:has(> li:only-child), .title-page + .org:last-child > .org-cover { display: none; }
  .toc h2, .kind > h2 { font-size: 18px; }
  .toc h2 { border: 0; margin-bottom: 6px; }
  @media (max-width: 480px) {
    .sheet { padding: 18px 16px; }
    .title-page h1 { font-size: 22px; }
  }
</style>`;

export function RunbookPreview({ load }: { load: () => Promise<{ url: string }> }) {
  const [html, setHtml] = useState("");
  const [failed, setFailed] = useState(false);
  // A mounted preview belongs to one job. Never reload a signed link on a table refresh.
  const [request] = useState(() => load);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void request().then(async ({ url }) => {
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error("Runbook unavailable");
      const content = await response.text();
      if (!content.trim()) throw new Error("Empty runbook");
      // The generated toolbar uses window.print(), unavailable in a sandbox.
      if (!signal.aborted) setHtml(content.replace("</head>", previewStyle + "</head>"));
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [request]);
  if (failed) return <p role="alert">Preview unavailable. Download the runbook to read it.</p>;
  if (!html) return <p role="status">Loading runbook…</p>;
  return <iframe className="job-drawer__preview" title="Runbook preview" sandbox="" referrerPolicy="no-referrer" srcDoc={html} />;
}
