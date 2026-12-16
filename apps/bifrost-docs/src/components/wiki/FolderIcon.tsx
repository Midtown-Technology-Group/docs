import { BookOpen, Cloud, Database, Folder, FolderOpen, Headphones, KeyRound, Laptop, Network, Shield, Users } from "lucide-react";

const choices = [
  ["Book", BookOpen, "#4679ab"], ["People", Users, "#8762ba"], ["Network", Network, "#00827d"],
  ["Security", Shield, "#b6792f"], ["Service desk", Headphones, "#5e7897"], ["Devices", Laptop, "#5573b7"],
  ["Access", KeyRound, "#ac6f46"], ["Cloud", Cloud, "#4284ac"], ["Data", Database, "#8567ac"],
] as const;

// Only suggest an icon for familiar top-level categories. Never write a guess.
export function suggestedFolderIcon(name: string) {
  if (/\b(getting started|handbook|runbooks|guides)\b/i.test(name)) return "Book";
  if (/\b(identity|people|users|staff)\b/i.test(name)) return "People";
  if (/\b(network|networking|vpn)\b/i.test(name)) return "Network";
  if (/\b(security|incident response)\b/i.test(name)) return "Security";
  if (/\b(service desk|help desk|helpdesk|support)\b/i.test(name)) return "Service desk";
  if (/\b(devices|hardware|workstations)\b/i.test(name)) return "Devices";
  if (/\b(cloud|azure|aws)\b/i.test(name)) return "Cloud";
  return undefined;
}

export function FolderIcon({ icon, open }: { icon?: string; open: boolean }) {
  const choice = choices.find(([name]) => name === icon);
  const Icon = choice?.[1] ?? (open ? FolderOpen : Folder);
  return <Icon className="wiki-tree__icon wiki-tree__icon--folder" aria-hidden="true"
    style={choice && { color: `color-mix(in srgb, ${choice[2]} 88%, var(--bf-ink))` }} />;
}

export function FolderIconPicker({ value, onPick, onClose, busy }: {
  value?: string; onPick: (value: string) => void; onClose: () => void; busy: boolean;
}) {
  return <div role="group" aria-label="Folder icon" className="wiki-tree__palette"
    onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
    {["", "Folder", ...choices.map(([name]) => name)].map(name => <button type="button" key={name}
      autoFocus={name === (value ?? "")} aria-label={name || "Automatic"} title={name || "Automatic"}
      aria-pressed={name === (value ?? "")} disabled={busy} onClick={() => onPick(name)}>
      {name ? <FolderIcon icon={name} open={false} /> : "Auto"}
    </button>)}
  </div>;
}
