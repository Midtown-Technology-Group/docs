import { useState } from "react";
import { Check, ChevronDown, ChevronRight, Minus } from "lucide-react";
import { BfDataTable, type BfDataColumn } from "@/components/bifrost/BfDataTable";
import { ROLE_COLUMNS, ROLE_NOTES, ROLE_ROWS, ROLE_SUMMARY, SUMMARY_COLUMNS, SUMMARY_NOTES, type RoleCell, type RoleColumn, type RoleRow, type SummaryRow } from "@/lib/roleMatrix";
import "./RoleMatrix.css";

function Cell({ value }: { value: RoleCell }) {
  if (value === true) return <Check size={15} className="role-matrix__yes" aria-label="Allowed" />;
  if (value === false) return <Minus size={15} className="role-matrix__no" aria-label="Not allowed" />;
  return <span className="role-matrix__limit">{value}</span>;
}

type Audience = RoleColumn["audience"];

function summaryColumns(): BfDataColumn<SummaryRow>[] {
  return [
    { id: "role", header: "Role", cell: (row) => <strong className="role-matrix__role">{row.role}</strong>, width: "16%" },
    ...SUMMARY_COLUMNS.map((column, index): BfDataColumn<SummaryRow> => ({ id: column.id, header: column.label, cell: (row) => <Cell value={row.cells[index]} />, clampLines: 0 })),
  ];
}

function detailColumns(audience: Audience): BfDataColumn<RoleRow>[] {
  return [
    { id: "action", header: "Permission", cell: (row) => <span className="role-matrix__action"><small>{row.group}</small>{row.action}</span>, clampLines: 0 },
    ...ROLE_COLUMNS.flatMap((column, index): BfDataColumn<RoleRow>[] => column.audience !== audience ? [] : [{
      id: column.id,
      header: column.role,
      cell: (row) => <Cell value={row.cells[index]} />,
      width: "14%",
    }]),
  ];
}

/** Read-only summary of what each Docs role can do for one audience (customer or provider users), with every permission one click away. */
export function RoleMatrix({ audience }: { audience: Audience }) {
  const [details, setDetails] = useState(false);
  const rows = ROLE_SUMMARY.filter((row) => row.audience === audience);
  const notes = SUMMARY_NOTES.filter((note) => audience === "Provider" ? note.startsWith("*") : !note.startsWith("*"));
  return <section className="access-card role-matrix" aria-labelledby="role-matrix-heading">
    <header><h2 id="role-matrix-heading">{audience === "Customer" ? "Customer roles" : "Staff roles"}</h2></header>
    <BfDataTable<SummaryRow> className="role-matrix__table" ariaLabel="What each role can do" rows={rows} columns={summaryColumns()} getRowId={(row) => row.id} maxHeight="none" minWidth="760px" />
    {notes.length > 0 && <ul className="role-matrix__notes">{notes.map((note) => <li key={note}>{note}</li>)}</ul>}
    <button type="button" className="role-matrix__toggle" aria-expanded={details} onClick={() => setDetails(!details)}>
      {details ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}Every permission
    </button>
    {details && <>
      <BfDataTable<RoleRow> className="role-matrix__table" ariaLabel="Every permission by role" rows={ROLE_ROWS} columns={detailColumns(audience)} getRowId={(row) => row.action} maxHeight="none" minWidth="560px" />
      <ul className="role-matrix__notes">{ROLE_NOTES.map((note) => <li key={note}>{note}</li>)}</ul>
    </>}
  </section>;
}
