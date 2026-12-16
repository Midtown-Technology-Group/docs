# Shared asset templates and JSON exchange

Implementation of [Docs #1, section 2](https://github.com/gobifrost/bifrost-docs/issues/1). An administrator can start from a firewall definition, customize it once, and share the definition with another installation without copying any client records.

## Using templates

In Settings → Custom asset types, keep blank creation and add **From template** and **Import JSON**. Add **Export JSON** to each eligible type. Use the existing provider Docs administrator and platform administrator permissions. Show that saving creates a shared definition for all organizations. Leave individual asset records and type grants unchanged.

1. Select a bundled template or choose a local JSON file. Show the type name, field order, required flags, dropdown choices and any validation errors before saving.
2. Open a copy in the existing AssetTypeEditor. Allow edits and a local active/inactive choice. Cancel makes no writes.
3. Save through the existing shared creation path with a new native identity. If a trimmed, case-insensitive name matches an active or inactive type, require a different name. Check across the entire library, including rows beyond the first page. Never overwrite an IT Glue definition or remap existing assets.
4. Export one definition per file. Show the exact portable content for review, including default values and dropdowns that might contain customer-specific text.

## Version 1 file

Use the same parser and validation for bundled examples and imported files. The version identifies the file format. The field keys are the stable names used by integrations.

```json
{
  "schema_version": 1,
  "name": "Firewall",
  "icon": "Shield",
  "fields": [
    {
      "key": "deployment_mode",
      "name": "Deployment mode",
      "type": "select",
      "required": true,
      "show_in_list": true,
      "default_value": null,
      "options": ["Standalone", "High availability"]
    }
  ]
}
```

Allow the editor's supported native field definitions, including section headers. Upload fields carry no files or file references. Preserve field and dropdown order. Reject invalid keys, duplicate keys, invalid defaults, empty or duplicate dropdown choices, unknown properties, unsupported versions and malformed or oversized input. Limits are 1 MiB per file and 250 fields. Return errors with field names or positions.

Build exports from an explicit list of portable properties. Exclude IDs, organization, access grants, active state, source metadata, raw payloads and asset values. Block import or export of protected, unknown or unsupported source-only fields with an explanation. Avoid silently losing fields or exporting the editor's preserved raw source objects.

## Scope

The bundled Firewall and Network switch examples use fictional values. They are local examples pending review of [community templates](https://github.com/gobifrost/bifrost-docs/issues/1). Editing a copy leaves the original intact. IT Glue definitions stay source-managed and cannot be exported. The download runs locally in the browser.

The shared management workflow records creation, import, update and deletion in the provider audit trail. Events contain the type ID, source, actor, timestamp, field count and active state. Defaults and dropdown values stay out of the log. Types with linked assets can be deactivated. Deletion requires removing those references first.

Version 1 handles one definition at a time. It does not merge types, move existing assets or apply remote updates.
