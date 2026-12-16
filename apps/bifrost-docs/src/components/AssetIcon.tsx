import { useState, type ComponentProps } from "react";
import {
  Layers, Server, Network, Router, Cable, Wifi, Monitor, Laptop, Printer, Smartphone,
  HardDrive, Database, Cloud, Globe, Shield, ShieldCheck, Lock, KeyRound, Fingerprint, Camera,
  Building2, MapPin, Users, User, Headphones, Phone, Mail, Calendar, Clock, FileText,
  Folder, BookOpen, ClipboardList, Tag, CreditCard, Package, Box, Archive, Boxes, LayoutGrid,
  Code, Terminal, Settings, Wrench, Cpu, Zap, Activity, Radio, Video, HeartPulse,
} from "lucide-react";

const choices = {
  Layers, Server, Network, Router, Cable, Wifi, Monitor, Laptop, Printer, Smartphone,
  HardDrive, Database, Cloud, Globe, Shield, ShieldCheck, Lock, KeyRound, Fingerprint, Camera,
  Building2, MapPin, Users, User, Headphones, Phone, Mail, Calendar, Clock, FileText,
  Folder, BookOpen, ClipboardList, Tag, CreditCard, Package, Box, Archive, Boxes, LayoutGrid,
  Code, Terminal, Settings, Wrench, Cpu, Zap, Activity, Radio, Video, HeartPulse,
};
const names = Object.keys(choices) as (keyof typeof choices)[];
const normalize = (value: string) => value.replace(/[-_ ]/g, "").toLowerCase();
const label = (name: string) => name.replace(/([a-z])([A-Z])/g, "$1 $2");
export function assetIconName(value: unknown) {
  const key = typeof value === "string" ? normalize(value) : "";
  return names.find(name => normalize(name) === key) ?? "Layers";
}
export function assetIcon(value: unknown) {
  return choices[assetIconName(value)];
}
export function AssetIcon({ name, ...props }: Omit<ComponentProps<typeof Layers>, "name"> & { name: unknown }) {
  const Icon = assetIcon(name);
  return <Icon aria-hidden="true" {...props} />;
}

export function AssetIconPicker({ value, onChange }: { value: string; onChange: (icon: string) => void }) {
  const [open, setOpen] = useState(false);
  const current = assetIconName(value);
  return <div className="bds-field">
    <span className="bds-field__label">Icon</span>
    <button type="button" className="flex h-9 items-center gap-2 rounded-md border bg-background px-3 text-sm" aria-expanded={open}
      aria-label={`Choose icon, ${label(current)}`} onClick={() => setOpen(!open)}>
      <AssetIcon name={current} size={16} />{label(current)}<span className="ml-auto text-xs text-[var(--bf-primary)]">{open ? "Close" : "Change"}</span>
    </button>
    {open && <div role="group" aria-label="Asset icons" className="grid grid-cols-[repeat(auto-fit,minmax(32px,1fr))] gap-1 rounded-lg border bg-background p-2">
      {names.map(name => <button type="button" key={name} aria-pressed={current === name} aria-label={label(name)} title={label(name)}
        className="grid h-8 place-items-center rounded hover:bg-muted aria-pressed:bg-[var(--bf-primary)] aria-pressed:text-white"
        onClick={() => { onChange(name); setOpen(false); }}>
        <AssetIcon name={name} size={17} />
      </button>)}
    </div>}
  </div>;
}
