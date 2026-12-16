import { useEffect, useState } from "react";
import { AssetIcon } from "@/components/AssetIcon";
import { useWorkflowMutation } from "@/lib/data";

export type IntegrationBrand = { name: string; icon: string };
type BrandResponse = { sources?: Record<string, IntegrationBrand> };
const PNG_DATA_URL = /^data:image\/png;base64,[a-z0-9+/]+={0,2}$/i;
export const INTEGRATION_BRANDING_WORKFLOW = "functions/integration_sources.py::docs_integration_source_branding";
export function isIntegrationLogo(icon: unknown): icon is string {
  return typeof icon === "string" && PNG_DATA_URL.test(icon);
}
export function IntegrationIcon({
  icon,
  size = 20,
  className,
  alt = "",
}: {
  icon: unknown;
  size?: number;
  className?: string;
  alt?: string;
}) {
  if (isIntegrationLogo(icon))
    return <img className={className} src={icon} width={size} height={size} alt={alt} />;
  return <AssetIcon name={icon} size={size} className={className} aria-hidden={alt ? undefined : true} />;
}
function sourceKeys(values: readonly unknown[]) {
  return [
    ...new Set(
      values
        .filter((value): value is string => typeof value === "string" && value.trim() !== "")
        .map((value) => value.trim()),
    ),
  ].sort();
}
/** Resolve only brands used in the current view, keeping visibility authorization server-side. */
export function useIntegrationBranding(values: readonly unknown[]) {
  const requestKey = sourceKeys(values).join("\u001f");
  const workflow = useWorkflowMutation<BrandResponse>(INTEGRATION_BRANDING_WORKFLOW);
  const [brands, setBrands] = useState<Record<string, IntegrationBrand>>({});
  useEffect(() => {
    let active = true;
    const keys = requestKey ? requestKey.split("\u001f") : [];
    setBrands({});
    async function load() {
      const result: Record<string, IntegrationBrand> = {};
      for (let i = 0; active && i < keys.length; i += 100) {
        const response = await workflow.mutate({ source_keys: keys.slice(i, i + 100) });
        if (response?.sources) Object.assign(result, response.sources);
      }
      if (active && keys.length) setBrands(result);
    }
    // Branding is optional. The original card and tile remain usable on failure.
    void load().catch(() => {});
    return () => {
      active = false;
    };
    // SDK mutation handles can change on every render. Only source changes need a lookup.
  }, [requestKey]);
  return { brands };
}
