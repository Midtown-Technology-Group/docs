import { targetOptions } from "@/lib/recordReferences";
import type { AssetFieldType, AssetTypeField, AssetTypeValues } from "./AssetTypeEditor";

export const ASSET_TYPE_TEMPLATE_SCHEMA_VERSION = 1;
export const ASSET_TYPE_TEMPLATE_MAX_BYTES = 1024 * 1024;
export const ASSET_TYPE_TEMPLATE_MAX_FIELDS = 250;
const maxNameLength = 240;
const maxIconLength = 100;
const maxFieldKeyLength = 128;
const maxFieldNameLength = 240;
const maxOptionLength = 500;
const maxDefaultLength = 2_000;

const portableFieldTypes: AssetFieldType[] = ["text", "textbox", "richtext", "number", "date", "checkbox", "select", "header", "url", "tag", "upload", "relationship"];
const rootProperties = new Set(["schema_version", "name", "icon", "fields"]);
const fieldProperties = new Set(["key", "name", "type", "required", "show_in_list", "default_value", "options"]);

export type PortableAssetTypeField = Pick<AssetTypeField, "key" | "name" | "type" | "required" | "show_in_list" | "default_value" | "options">;
export type AssetTypeTemplate = {
  schema_version: typeof ASSET_TYPE_TEMPLATE_SCHEMA_VERSION;
  name: string;
  icon?: string;
  fields: PortableAssetTypeField[];
};
export type ParsedAssetTypeTemplate = { definition?: AssetTypeTemplate; errors: string[] };

/** Deliberately fictional examples, suitable for starting a local shared definition. */
export const bundledAssetTypeTemplates: AssetTypeTemplate[] = [
  {
    schema_version: 1,
    name: "Firewall",
    icon: "Shield",
    fields: [
      { key: "manufacturer", name: "Manufacturer", type: "text", required: true, show_in_list: true, default_value: null, options: null },
      { key: "model", name: "Model", type: "text", required: true, show_in_list: true, default_value: null, options: null },
      { key: "deployment_mode", name: "Deployment mode", type: "select", required: true, show_in_list: true, default_value: "Standalone", options: ["Standalone", "High availability"] },
      { key: "management_address", name: "Management address", type: "url", required: false, show_in_list: false, default_value: null, options: null },
    ],
  },
  {
    schema_version: 1,
    name: "Network switch",
    icon: "Network",
    fields: [
      { key: "manufacturer", name: "Manufacturer", type: "text", required: true, show_in_list: true, default_value: null, options: null },
      { key: "model", name: "Model", type: "text", required: true, show_in_list: true, default_value: null, options: null },
      { key: "port_count", name: "Port count", type: "number", required: true, show_in_list: true, default_value: null, options: null },
      { key: "power_over_ethernet", name: "Power over Ethernet", type: "select", required: false, show_in_list: false, default_value: "No", options: ["No", "Yes"] },
    ],
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function unknownProperties(value: Record<string, unknown>, allowed: Set<string>, path: string, errors: string[]) {
  Object.keys(value).filter((key) => !allowed.has(key)).forEach((key) => errors.push(`${path} has unknown property “${key}”.`));
}

function requiredString(value: unknown, path: string, errors: string[]): string | undefined {
  if (typeof value !== "string" || !value.trim()) { errors.push(`${path} must be a non-empty string.`); return undefined; }
  return value.trim();
}

function withinLimit(value: string | undefined, maximum: number, path: string, errors: string[]) {
  if (value && value.length > maximum) errors.push(`${path} must be at most ${maximum} characters.`);
}

function parseField(raw: unknown, index: number, errors: string[]): PortableAssetTypeField | undefined {
  const path = `fields[${index}]`;
  if (!isRecord(raw)) { errors.push(`${path} must be an object.`); return undefined; }
  unknownProperties(raw, fieldProperties, path, errors);
  const key = requiredString(raw.key, `${path}.key`, errors);
  const name = requiredString(raw.name, `${path}.name`, errors);
  const type = typeof raw.type === "string" && portableFieldTypes.includes(raw.type as AssetFieldType) ? raw.type as AssetFieldType : undefined;
  if (!type) errors.push(`${path}.type must be a supported field type.`);
  if (key && !/^[a-zA-Z0-9_-]+$/.test(key)) errors.push(`${path}.key may contain only letters, numbers, hyphens, and underscores.`);
  withinLimit(key, maxFieldKeyLength, `${path}.key`, errors);
  withinLimit(name, maxFieldNameLength, `${path}.name`, errors);
  if (typeof raw.required !== "boolean") errors.push(`${path}.required must be true or false.`);
  if (typeof raw.show_in_list !== "boolean") errors.push(`${path}.show_in_list must be true or false.`);
  const defaultValue = raw.default_value;
  if (defaultValue !== null && typeof defaultValue !== "string") errors.push(`${path}.default_value must be a string or null.`);
  if (typeof defaultValue === "string" && defaultValue.length > maxDefaultLength) errors.push(`${path}.default_value must be at most ${maxDefaultLength} characters.`);
  const rawOptions = raw.options;
  const options = Array.isArray(rawOptions) ? rawOptions : rawOptions === null ? null : undefined;
  if (options === undefined) errors.push(`${path}.options must be an array or null.`);
  if (Array.isArray(options)) {
    const seen = new Set<string>();
    options.forEach((option, optionIndex) => {
      if (typeof option !== "string" || !option.trim()) errors.push(`${path}.options[${optionIndex}] must be a non-empty string.`);
      else {
        if (option.trim().length > maxOptionLength) errors.push(`${path}.options[${optionIndex}] must be at most ${maxOptionLength} characters.`);
        const normalized = option.trim().toLocaleLowerCase();
        if (seen.has(normalized)) errors.push(`${path}.options has duplicate choice “${option.trim()}”.`);
        seen.add(normalized);
      }
    });
  }
  if (type === "relationship") {
    if (options?.length !== 1 || !targetOptions.some(item => item.value === options[0])) {
      errors.push(`${path} needs a portable target. Relationships to a specific local asset type cannot be shared across installations.`);
    }
  } else if (type === "select") {
    if (!Array.isArray(options) || options.length === 0) errors.push(`${path}.options must contain at least one dropdown choice.`);
    if (typeof defaultValue === "string" && !options?.includes(defaultValue)) errors.push(`${path}.default_value must match one of the dropdown choices.`);
  } else if (options !== null) errors.push(`${path}.options must be null unless the type is select.`);
  if ((type === "header" || type === "upload" || type === "relationship" || type === "richtext") && defaultValue !== null) errors.push(`${path}.default_value must be null for ${type} fields.`);
  if (type === "checkbox" && typeof defaultValue === "string" && !["true", "false"].includes(defaultValue.toLocaleLowerCase())) errors.push(`${path}.default_value must be true, false, or null for checkbox fields.`);
  if (type === "number" && typeof defaultValue === "string" && (!defaultValue.trim() || !Number.isFinite(Number(defaultValue)))) errors.push(`${path}.default_value must be a finite number or null for number fields.`);
  if (!key || !name || !type || typeof raw.required !== "boolean" || typeof raw.show_in_list !== "boolean" || (defaultValue !== null && typeof defaultValue !== "string") || options === undefined) return undefined;
  return { key, name, type, required: raw.required, show_in_list: raw.show_in_list, default_value: defaultValue, options: options ? options.map((option) => String(option).trim()) : null };
}

export function parseAssetTypeTemplate(text: string): ParsedAssetTypeTemplate {
  if (new TextEncoder().encode(text).byteLength > ASSET_TYPE_TEMPLATE_MAX_BYTES) return { errors: ["The JSON file is larger than the 1 MiB limit."] };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { errors: ["The selected file is not valid JSON."] }; }
  if (!isRecord(raw)) return { errors: ["The template must be a JSON object."] };
  const errors: string[] = [];
  unknownProperties(raw, rootProperties, "Template", errors);
  if (raw.schema_version !== ASSET_TYPE_TEMPLATE_SCHEMA_VERSION) errors.push(`schema_version must be ${ASSET_TYPE_TEMPLATE_SCHEMA_VERSION}.`);
  const name = requiredString(raw.name, "name", errors);
  withinLimit(name, maxNameLength, "name", errors);
  const icon = raw.icon === undefined ? undefined : typeof raw.icon === "string" ? raw.icon.trim() : undefined;
  if (raw.icon !== undefined && icon === undefined) errors.push("icon must be a string.");
  withinLimit(icon, maxIconLength, "icon", errors);
  if (!Array.isArray(raw.fields)) errors.push("fields must be an array.");
  else if (raw.fields.length > ASSET_TYPE_TEMPLATE_MAX_FIELDS) errors.push(`fields may contain at most ${ASSET_TYPE_TEMPLATE_MAX_FIELDS} definitions.`);
  const fields = Array.isArray(raw.fields) ? raw.fields.map((field, index) => parseField(field, index, errors)).filter((field): field is PortableAssetTypeField => Boolean(field)) : [];
  const seenKeys = new Set<string>();
  fields.forEach((field) => {
    const normalized = field.key.toLocaleLowerCase();
    if (seenKeys.has(normalized)) errors.push(`fields has duplicate key “${field.key}”.`);
    seenKeys.add(normalized);
  });
  if (errors.length || !name || !Array.isArray(raw.fields) || fields.length !== raw.fields.length) return { errors };
  return { definition: { schema_version: ASSET_TYPE_TEMPLATE_SCHEMA_VERSION, name, ...(icon ? { icon } : {}), fields }, errors: [] };
}

export function assetTypeValuesFromTemplate(template: AssetTypeTemplate, active = true): AssetTypeValues {
  return {
    name: template.name,
    icon: template.icon ?? "",
    active,
    fields: template.fields.map((field) => ({ ...field, options: field.options ? [...field.options] : null })),
  };
}

function portableAssetTypeField(field: AssetTypeField): PortableAssetTypeField {
  return {
    key: field.key, name: field.name, type: field.type, required: field.required,
    show_in_list: field.show_in_list, default_value: field.default_value,
    options: field.options ? [...field.options] : null,
  };
}

export function assetTypeFieldTemplate(field: AssetTypeField): PortableAssetTypeField | undefined {
  if (field.readOnly) return undefined;
  const errors: string[] = [];
  const definition = parseField(portableAssetTypeField(field), 0, errors);
  return errors.length ? undefined : definition;
}

/** Create an explicit portable payload; editor-only and source-system fields never leave the browser. */
export function exportAssetTypeTemplate(values: AssetTypeValues): AssetTypeTemplate {
  const protectedField = values.fields.find((field) => field.readOnly || !portableFieldTypes.includes(field.type));
  if (protectedField) throw new Error(`“${protectedField.name || protectedField.key}” is a protected or unsupported source-only field and cannot be exported.`);
  const definition: AssetTypeTemplate = {
    schema_version: ASSET_TYPE_TEMPLATE_SCHEMA_VERSION,
    name: values.name.trim(),
    ...(values.icon.trim() ? { icon: values.icon.trim() } : {}),
    fields: values.fields.map(portableAssetTypeField),
  };
  const result = parseAssetTypeTemplate(JSON.stringify(definition));
  if (!result.definition) throw new Error(result.errors.join(" "));
  return result.definition;
}
