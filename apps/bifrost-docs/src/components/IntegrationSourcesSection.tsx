import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { CheckCircle2, ChevronRight, Image as ImageIcon, LayoutGrid, Search, Upload } from "lucide-react";
import { AssetIconPicker, assetIconName } from "@/components/AssetIcon";
import { IntegrationIcon, isIntegrationLogo } from "@/components/IntegrationBrand";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfTextField } from "@/components/bifrost/BfField";
import { useWorkflowMutation } from "@/lib/data";
import "./IntegrationSourcesSection.css";

type Source = { source_key: string; name: string; icon: string; asset_count: number; tile_count: number };
type SourceList = { sources?: Source[] };
const LIST = "functions/integration_sources.py::docs_integration_sources_admin_list";
const SAVE = "functions/integration_sources.py::docs_integration_sources_save";
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const plural = (value: number, noun: string) => `${value.toLocaleString()} ${noun}${value === 1 ? "" : "s"}`;
function sourcesFrom(value: unknown): Source[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): Source[] => {
    const row = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const source_key = typeof row.source_key === "string" ? row.source_key.trim() : "";
    const name = typeof row.name === "string" ? row.name.trim() : "";
    return source_key && name
      ? [
          {
            source_key,
            name,
            icon: typeof row.icon === "string" ? row.icon : "",
            asset_count: Math.max(0, Number(row.asset_count) || 0),
            tile_count: Math.max(0, Number(row.tile_count) || 0),
          },
        ]
      : [];
  });
}
async function toPng(file: File) {
  if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) throw new Error("Choose a PNG, JPG, or WebP image.");
  if (file.size > 1_000_000) throw new Error("Choose an image up to 1 MB.");
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("The image could not be read."));
    reader.onerror = () => reject(new Error("The image could not be read."));
    reader.readAsDataURL(file);
  });
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("The image could not be decoded."));
    element.src = data;
  });
  const scale = Math.min(1, 96 / Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height));
  const width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale));
  const height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Image conversion is unavailable in this browser.");
  context.drawImage(image, 0, 0, width, height);
  const png = canvas.toDataURL("image/png");
  if (!isIntegrationLogo(png) || atob(png.split(",")[1]).length > 32_000)
    throw new Error("The converted PNG is too large. Choose a simpler logo.");
  return png;
}

export function IntegrationSourcesSection() {
  const list = useWorkflowMutation<SourceList>(LIST);
  const saveSource = useWorkflowMutation<Source>(SAVE);
  const input = useRef<HTMLInputElement>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [selectedKey, setSelectedKey] = useState("");
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("");
  const [mode, setMode] = useState<"custom" | "builtin">("builtin");
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError("");
      try {
        const next = sourcesFrom((await list.mutate()).sources);
        if (!active) return;
        setSources(next);
        setSelectedKey((current) =>
          next.some((source) => source.source_key === current) ? current : (next[0]?.source_key ?? ""),
        );
      } catch (cause) {
        if (active) setError(errorText(cause));
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, []);
  const selected = sources.find((source) => source.source_key === selectedKey) ?? null;
  useEffect(() => {
    if (selected) {
      setName(selected.name);
      setIcon(selected.icon);
      setMode(isIntegrationLogo(selected.icon) ? "custom" : "builtin");
      setError("");
    }
  }, [selectedKey]);
  const displayName = name.trim();
  const activeIcon = mode === "custom" && !isIntegrationLogo(icon) ? "" : icon;
  const visible = sources.filter((source) =>
    `${source.name} ${source.source_key}`.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      setError("");
      setIcon(await toPng(file));
      setMode("custom");
    } catch (cause) {
      setError(errorText(cause));
    }
  }
  async function save() {
    if (!selected || !displayName) return;
    setSaving(true);
    setError("");
    try {
      const saved = await saveSource.mutate({
        source_key: selected.source_key,
        name: displayName,
        icon: activeIcon,
      });
      const next = sourcesFrom([saved])[0] ?? { ...selected, name: displayName, icon: activeIcon };
      setSources((current) =>
        current.map((source) => (source.source_key === next.source_key ? { ...source, ...next } : source)),
      );
      setName(next.name);
      setIcon(next.icon);
      setMode(isIntegrationLogo(next.icon) ? "custom" : "builtin");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }
  if (loading) return <p className="text-sm text-muted-foreground">Loading integration sources…</p>;
  if (!selected)
    return (
      <BfAlert
        tone={error ? "danger" : "info"}
        title={error ? "Integration sources are unavailable" : "No integration sources"}
      >
        {error || "Sources appear after an integration has published assets or dashboard tiles."}
      </BfAlert>
    );
  return (
    <div className="integration-sources">
      <aside className="integration-sources__list" aria-label="Integration sources">
        <label className="integration-sources__filter">
          <Search size={15} />
          <span className="sr-only">Find a source</span>
          <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Find a source…" />
        </label>
        {visible.map((source) => (
          <button
            type="button"
            key={source.source_key}
            className="integration-sources__item"
            aria-current={source.source_key === selectedKey}
            disabled={saving}
            onClick={() => setSelectedKey(source.source_key)}
          >
            <span className="integration-sources__icon">
              <IntegrationIcon icon={source.icon} size={21} />
            </span>
            <span>
              <strong>{source.name}</strong>
              <small>{source.source_key}</small>
            </span>
            {source.source_key === selectedKey && <ChevronRight size={16} />}
          </button>
        ))}
      </aside>
      <section className="integration-sources__editor">
        <div className="integration-sources__body">
          <h2>Edit source</h2>
          <div className="integration-sources__fields">
            <BfTextField
              label="Display name"
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
            />
            <BfTextField
              className="integration-sources__readonly"
              label="Source key"
              value={selected.source_key}
              readOnly
            />
          </div>
          <div>
            <h3>Icon</h3>
            <div className="integration-sources__tabs">
              <button type="button" aria-pressed={mode === "custom"} onClick={() => setMode("custom")}>
                <ImageIcon size={15} />
                Custom logo
              </button>
              <button
                type="button"
                aria-pressed={mode === "builtin"}
                onClick={() => {
                  setMode("builtin");
                  if (isIntegrationLogo(icon)) setIcon("Activity");
                }}
              >
                <LayoutGrid size={15} />
                Built-in icon
              </button>
            </div>
            {mode === "custom" ? (
              <div className="integration-sources__upload">
                <span className="integration-sources__preview-icon">
                  <IntegrationIcon icon={activeIcon} size={48} />
                </span>
                <div>
                  <BfButton variant="secondary" icon={<Upload size={15} />} onClick={() => input.current?.click()}>
                    {isIntegrationLogo(icon) ? "Replace logo" : "Choose logo"}
                  </BfButton>
                  {isIntegrationLogo(icon) && (
                    <BfButton
                      variant="secondary"
                      onClick={() => {
                        setIcon("Activity");
                        setMode("builtin");
                      }}
                    >
                      Remove
                    </BfButton>
                  )}
                  <small>PNG, JPG or WebP · converted to a small PNG</small>
                </div>
                <input
                  ref={input}
                  className="sr-only"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  aria-label="Upload custom logo"
                  onChange={(event) => void upload(event)}
                />
              </div>
            ) : (
              <AssetIconPicker value={assetIconName(icon)} onChange={setIcon} />
            )}
          </div>
          <div className="integration-sources__preview">
            <h3>Preview</h3>
            <div className="integration-sources__previews">
              <div>
                <small>Asset card</small>
                <article>
                  <header>
                    <IntegrationIcon icon={activeIcon} size={21} />
                    {displayName || selected.name}
                  </header>
                  <p>
                    <span>Agent version</span>8.1.2
                  </p>
                  <p>
                    <span>Pending patches</span>0
                  </p>
                </article>
              </div>
              <div>
                <small>Dashboard tile</small>
                <article>
                  <header>
                    <IntegrationIcon icon={activeIcon} size={21} />
                    Managed devices
                    <CheckCircle2 size={16} />
                  </header>
                  <strong>48 of 50 online</strong>
                  <small>Updated 4 min ago</small>
                </article>
              </div>
            </div>
          </div>
          {error && (
            <BfAlert tone="danger" title="Integration source could not be saved">
              {error}
            </BfAlert>
          )}
        </div>
        <footer>
          <p>
            Applies to {plural(selected.asset_count, "asset")} and {plural(selected.tile_count, "tile")}
          </p>
          <BfButton
            variant="secondary"
            onClick={() => {
              setName(selected.name);
              setIcon(selected.icon);
              setMode(isIntegrationLogo(selected.icon) ? "custom" : "builtin");
            }}
          >
            Cancel
          </BfButton>
          <BfButton disabled={!displayName || !activeIcon || saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save changes"}
          </BfButton>
        </footer>
      </section>
    </div>
  );
}
