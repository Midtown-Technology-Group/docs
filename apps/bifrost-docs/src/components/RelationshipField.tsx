import { useRef, useState } from "react";
import { Link2, X } from "lucide-react";
import { BfButton } from "./bifrost/BfButton";
import { SearchDialog } from "./layout/SearchDialog";
import { RecordChip } from "./RecordChip";

export function RelationshipField({ label, value, target, organizationId, onChange, error }: {
  label: string; value: unknown; target?: string; organizationId: string; onChange: (value: string) => void; error?: string;
}) {
  const field = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  return <div ref={field} className="bds-field">
    <span className="bds-field__label">{label}</span>
    <div className="flex flex-wrap items-center gap-2">
      {!!value && <RecordChip passive value={value} target={target} organizationId={organizationId} />}
      <BfButton type="button" variant={value ? "ghost" : "secondary"} disabled={!target || !organizationId}
        icon={<Link2 size={15} />} onClick={() => setOpen(true)}>{value ? "Change" : "Choose record"}</BfButton>
      {!!value && <BfButton type="button" variant="ghost" aria-label={`Clear ${label}`} onClick={() => onChange("")} icon={<X size={15} />} />}
    </div>
    {error && <small role="alert">{error}</small>}
    {open && <SearchDialog container={field.current?.closest("dialog")} open onOpenChange={setOpen} organizationScope={organizationId} targetType={target}
      title={`Choose ${label.replace(/ \*$/, "")}`} onSelect={result => {
        onChange(`${result.kind}:${result.id}`);
        setOpen(false);
      }} />}
  </div>;
}
