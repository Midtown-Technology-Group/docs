import { useState } from "react";
import { BfTextField } from "../bifrost/BfField";

const fields = [
  ["version_label", "Version"], ["owner", "Owner"],
  ["last_reviewed_at", "Last reviewed"], ["next_review_at", "Next review"],
] as const;
type Field = typeof fields[number][0];
type Details = Record<Field, string>;
type Row = Record<string, unknown>;

function readDetails(row: Row): Details {
  return Object.fromEntries(fields.map(([key]) => [key, typeof row[key] === "string" ? row[key] : ""])) as Details;
}

export function useDocumentDetails(row: Row = {}) {
  const [initial] = useState(() => readDetails(row));
  const [values, setValues] = useState(initial);
  const changed = fields.filter(([key]) => initial[key] !== values[key].trim());
  const dirty = changed.length > 0;
  const payload = dirty ? { metadata: Object.fromEntries(changed.map(([key]) => [key, values[key].trim()])) } : {};
  const editor = <details className="document-details" open={fields.some(([key]) => Boolean(initial[key])) || undefined}>
    <summary>Document details</summary>
    <div className="document-details__fields">
      {fields.map(([key, label]) => <BfTextField key={key} label={label} type={key.endsWith("_at") ? "date" : "text"}
        maxLength={key === "version_label" ? 120 : key === "owner" ? 240 : undefined}
        placeholder={key === "owner" ? "Person or team" : key === "version_label" ? "e.g. 3.2" : undefined}
        value={values[key]} onChange={event => setValues({ ...values, [key]: event.target.value })} />)}
    </div>
  </details>;
  return { editor, dirty, payload };
}

export function DocumentDetails({ row }: { row: Row }) {
  const values = readDetails(row);
  const visible = fields.filter(([key]) => values[key]);
  if (!visible.length) return null;
  return <dl className="document-details__summary">{visible.map(([key, label]) => {
    const value = values[key];
    const date = key.endsWith("_at") ? new Date(value + "T00:00:00Z") : null;
    return <div key={key}><dt>{label}</dt><dd>{key === "owner" && <span aria-hidden="true" className="document-details__initials">
        {value.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase()}
      </span>}{date && Number.isFinite(date.getTime())
      ? <time dateTime={value}>{date.toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" })}</time>
      : value}</dd></div>;
  })}</dl>;
}
