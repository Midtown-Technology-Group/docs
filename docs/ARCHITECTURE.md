# Bifrost Docs architecture

## Decision

Bifrost Docs is a global, provider-operated Solution whose business records are
owned by actual Bifrost organizations. IT Glue is the source of truth during
migration. Bifrost becomes authoritative only after the final-delta reconciliation
and explicit go-live approval. Until then, each completed sync is one-way: it
creates IT Glue-owned Bifrost copies, overwrites their mapped fields only after an IT
Glue source change, and deletes only confirmed source-deleted copies. Local edits to
a mapped Bifrost copy remain until the next source change. Native Bifrost records are
never overwritten or deleted by the IT Glue migration.

The importer uses the IT Glue REST API. Account-export ZIPs are not part of the
normal path: an unknown multi-gigabyte ZIP plus extraction is not a safe workload
contract. The API-first path does not depend on node disk capacity.

## Boundaries

```mermaid
flowchart LR
    ITG["IT Glue API"] -->|"paged JSON"| WF["Resumable migration workflow"]
    ITG -->|"streamed binary"| WF
    WF --> MAP["Migration runs, items, and ID map"]
    WF --> DATA["Tenant-scoped Bifrost tables"]
    WF --> FILES["Tenant-scoped managed files"]
    DATA --> APP["Bifrost Docs app"]
    FILES --> APP
    DATA --> AGENT["Documentation Agent"]
    AGENT --> APP
```

### Tenant boundary

Every migrated business row contains the target Bifrost `organization_id`. Table
policies allow provider users to operate across customers and customer users to see
only rows matching their organization. File objects are written with the target
organization as their Bifrost file scope.

IT Glue organization IDs are never used as authorization boundaries. They are
retained only as source identifiers in the migration map. The Solution declares
the `IT Glue` Integration, including its required `api_key` secret, in
`.bifrost/connections.yaml`. The administrator configures that key and each
organization mapping in the Integration: the Bifrost organization is the mapping
scope and its external entity ID is the IT Glue organization ID. The importer uses
only those mappings; it neither matches names nor accepts manual ID pairs. The
Integration may also set `base_url`; otherwise the importer uses the IT Glue API
default, `https://api.itglue.com`.

### Secrets

Bifrost Docs replaces IT Glue, so password values, password notes and one-time
password seeds are stored here, encrypted:

- `docs_secrets_initialize` generates a 256-bit data key once and stores it in the
  `bifrost_docs_secret_keyring` secret config (global scope). The keyring is
  versioned for rotation. Browsers never receive it.
- The migration requests `show_password` and encrypts value and notes with
  AES-256-GCM before the row is written; the ciphertext is bound to organization,
  table and row ID. Plaintext never enters `raw`, fingerprints, logs, the
  knowledge index or the agent. `docs_secrets_backfill` encrypts rows imported
  before secrets were stored.
- IT Glue's API never returns OTP seeds (`/passwords/{id}/otp` gives only the current
  code), so rows only carry `itglue_otp_enabled`. `docs_import_otp_seeds` (provider
  Docs Administrator, one organization per call) creates a zip-password-protected,
  passwords-scoped IT Glue export, reads only `passwords.csv` (`otp_secret` column)
  over HTTP ranges, seals each seed into the row's ciphertext, audits
  `secret.otp_imported`, and deletes the export. Rerun it after a sync adds OTP logins.
- `docs_reveal_secret` (any Docs role) checks organization, restriction and the
  Passwords type grant, records an audit event, and returns the value or the
  current TOTP code (never the seed). Editors change secrets with
  `docs_set_password_secret`.
- Custom-asset password fields are IT Glue password records
  (`resource_type: flexible-asset-traits`) and use the same reveal path.

### Record-type access

Mirrors IT Glue's group asset-type permissions. `docs-type-grants` rows grant record
types (`documents`, `passwords`, `configurations`, `locations`,
`flexible-assets:*`, or a custom asset type ID) to everyone in an organization or to
one user; grants are unioned. (Policy claims cannot compare a row to the caller's
role list, so role-based grants would need materialized per-user rows.) Provider staff see every type unless limited (below).
Table policies enforce grants through the `docs_allowed_types` claim; workflows use
`modules/docs_access.allowed_types`. Each grant row also carries the managed-file
prefixes its type unlocks (`<org>/itglue/<type>` and `<org>/bifrost/<type>`), which
the `docs_type_*_file_paths` claims give the file policies, so customer users reach
only files belonging to granted record types. Manage customer grants in Settings → Customer
access. `docs_seed_access_defaults` applies the customer default to organizations that
follow it. The built-in default omits Passwords. A provider administrator can save a
different default or grant Passwords to an organization or a person.

Roles are not organization-scoped: a customer-organization user can hold any Docs
role. Workflows therefore treat the provider organization (or a platform
administrator) as a separate requirement for cross-organization and administrative
actions (`docs_access.require_provider_admin` / `caller_is_provider`), always
evaluated for the original caller rather than a Run As identity.

Provider staff are unlimited by default. A provider Docs Administrator can limit a
Reader or Editor to some record types and/or organizations (`functions/staff_access.py`,
Settings → Staff access). Limits live in `docs-staff-access` as marker rows
(`types_limited`, `orgs_limited`), allowed values, and generated managed-file prefixes;
the `docs_staff_*` claims apply them in every record-table and file policy, and
`docs_access.staff_scope` applies them in workflows. Docs Administrators are never
limited. File prefixes are recomputed on change and daily so new organizations are
covered.

### Revision history

Edits made through workflows (`docs_update_document`, `docs_update_draft`,
`docs_update_record`, `docs_set_password_secret`) first store the record's tracked
fields in `docs-revisions` (`modules/revisions.py`), keeping the newest 50 per record.
`docs_list_revisions` and `docs_restore_revision` check access to the underlying record;
the table itself has no browser policy. Restoring stores the current state as a new
revision. Password revisions keep the sealed secret columns, which stay bound to the
same row, so a restore recovers an overwritten value; old values are never returned.
IT Glue sync overwrites are not recorded as revisions.

### IT Glue links

`docs-settings.itglue_links_enabled` (Settings → IT Glue) controls every IT Glue link
and "Open in IT Glue" action. Turn it off at cutover; source URLs remain stored as
provenance.

### Files

Document images and attachments are not staged on worker disk. The migration obtains
a destination signed URL, opens the IT Glue download response as a stream, and
forwards chunks to managed storage. Metadata is committed only after the destination
upload succeeds. A partially transferred object is safe to retry because its object
key is deterministic. Restricted documents and folder descendants retain their
restricted marker, and their images and attachments are written to the corresponding
restricted managed-file location rather than the general content location.

### Knowledge and application scope

Knowledge indexing is deliberately a safe subset: it accepts only non-restricted,
non-archived document content with a stable citation and rejects a row with
secret-shaped data. Restricted or otherwise ineligible rows remove any existing
knowledge entry. The index uses text from document HTML, including headings,
list items, link labels and table cells. To refresh existing entries after an
upgrade, run `docs_sync_knowledge_index` as a Docs Administrator for each
organization, starting at offset zero and following `next_offset` until it is null.

The app contract is role-aware full CRUD for supported documentation
records, with source links, attachment and relationship handling, and an
Administrator-only migration area. Password records are read-only through the
browser table API. Authorized workflows handle secret edits, revision restores
and archive changes. Platform administrators retain their recovery policy.

Knowledge stores visible document text using the upstream HTML parser in
`modules/indexing_core.py`. Headings, list items, table rows and link text remain.
The parser drops markup, attributes and hidden content. While the
[file hold](ITGLUE_FILE_HOLD.md) is active, images contribute no text and
image-only documents have no entry. No descriptions are generated or reused.

The following behavior applies only after a reviewed release of the image hold.
An inline image can then contribute a `[Screenshot: ...]` description or a neutral
`[Image]` placeholder. Eligibility checks run before any insertion so an image
cannot split a sensitive phrase.

Descriptions come from the platform AI (`ai.complete` with the image and a
structured `description` / `contains_credential` result) and are produced only for
documents that already pass the indexing eligibility rules, so restricted, archived
and unpublished documents are never sent to a model. An image is described only when
its `docs-attachments` row is in the same organization, unrestricted, not quarantined,
without an integrity error, stored in `docs-content` (migrated `document_image`) or
`docs-attachments` (native editor upload), PNG, JPEG, GIF or WebP by both declared
type and file signature, at most 3.75 MB, and its bytes match the stored SHA-256.
Native uploads have no digest at registration; the indexer computes it from the bytes
once and records it on the attachment row.

`docs-image-descriptions` caches descriptions per organization by image SHA-256 and
uses the same read policy as `docs-documents`, because descriptions can contain
customer details. The secret checks run on the stored HTML and on the final text,
which covers every description. A description the model flags as showing a credential,
or that looks secret-shaped, is never cached or indexed: only the flag is stored, and
the whole document is removed from the index.

Inline syncs (edits, authoring, publication, migration) describe at most two new
images and stop starting new ones after 25 seconds. Documents still owed descriptions
are queued in `docs-index-pending`. The `docs_describe_pending_images` workflow,
scheduled every 15 minutes in `.bifrost/events.yaml`, drains that queue across active
organizations with a budget of 40 images per run and a 20-minute cutoff, then re-syncs
each document. A document whose images keep failing is dropped from the queue after
five failed pickups and stays indexed with placeholders. The admin
`docs_sync_knowledge_index` page shares a budget of 25 images. An unreadable or
undescribable image never fails a sync or an edit. Search re-validation converts HTML
without descriptions and never calls the AI.

### Native authoring

The agent-first authoring path creates and revises organization-scoped,
Bifrost-authored document drafts. Anyone who may edit a draft may publish it after
explicit confirmation: an Editor in the draft's organization (any organization for
provider staff), and only an Administrator for a restricted draft. A document published in the
provider organization is visible to provider staff, not customer users. Native
documents are independent of IT Glue mappings and are never overwritten by migration.

### Checkpoints and identity

Each destination row ID is UUIDv5 over:

`bifrost-docs:<target-org>:<resource-type>:<source-id>`

This gives every retry the same destination. `docs-migration-items` records the
resource state (`pending`, `running`, `succeeded`, `failed`, or `skipped`) and
attempt count. The run row holds phase/page cursors, a durable organization-mapping
queue, source-observation watermarks, reconciliation counts, cancellation state,
aggregate counts, and the latest execution ID. Delta runs skip only when an explicit
source `updated-at` matches the source map and the destination row still exists.

Reconciliation uses the per-run item table as a disk-backed seen ledger, so it does
not hold a tenant-sized ID set in memory. A mapped IT Glue row is skipped when its
source watermark and source fingerprint are unchanged, preserving local edits. An
IT Glue-owned destination becomes a deletion candidate only after a complete source
enumeration omitted its ID; the importer then performs a direct source GET and
deletes it only if that request returns 404. Other errors, incomplete enumeration,
and native Bifrost rows are retained.

A 24-hour workflow timeout is operational headroom, not the reliability mechanism.
The system remains correct if a worker stops between any two resources.

## Migration phases

1. Read the configured IT Glue Integration mappings; each mapping binds an existing
   Bifrost organization to its IT Glue organization ID.
2. Migrate folder/reference structures.
3. Migrate locations and configurations, including interfaces.
4. Migrate documents, sections, and flexible assets.
5. Migrate passwords with encrypted values and notes; import OTP seeds from an
   IT Glue export (`docs_import_otp_seeds`).
6. Stream document images and attachments.
7. Rebuild related-item relationships.
8. Reconcile source enumeration against destination rows and file metadata.
9. Build/search-index only after reconciliation is clean.

## Non-goals for the migration worker

- No full account ZIP generation, download, or extraction.
- No unbounded in-memory pagination result.
- No logging of API keys, passwords, OTP secrets, signed URLs, or document bodies.
- No Bifrost organization creation, name matching, or manual source/target ID pairs.
- No automatic source deletion or source write lock.

## Backup and recovery boundary

Recovery uses Bifrost platform full backup rather than an app export. A backup
captures configs, secrets, table data and all registered managed files, and preserves
document IDs; tables above 50,000 rows fail closed. Include the
`bifrost_docs_secret_keyring` secret config, and after a restore confirm the IT Glue
Integration credential is present and can authenticate.
