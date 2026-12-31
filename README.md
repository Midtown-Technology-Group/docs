# Bifrost Docs

Bifrost Docs is an installable [Bifrost](https://github.com/gobifrost/bifrost) Solution for
multi-tenant IT documentation. It is built for managed service providers: one provider
organization documents many customer organizations, and customers can optionally be given
scoped, read-only or editor access to their own records.

It can stand alone, or replace IT Glue through a resumable, API-based migration that keeps
syncing until you cut over.

## What is included

- **Documents.** A wiki with nested folders, an outline, a rich editor, inline images,
  attachments and related items. SOPs support checklists, callouts, highlights, text colors,
  four heading levels and embedded YouTube and Microsoft Stream videos. Expand Document
  details to record a version label, owner, last review date and next review date. The
  owner is a person or team name and does not grant access. Publishing and archiving
  control status. Saving an edit leaves the version label and review dates as entered. Use Insert video
  for a player or Set link for an ordinary link. Drafts are created by people or the agent. Restricted
  documents and folders are visible only to Docs Administrators.
- **Document navigation.** Use a page’s menu to add it to Favorites. Readers can use
  the star beside a page. Favorites stay in this browser for the signed-in person and
  organization. Recently viewed lists up to five other accessible pages from the recent
  history, excluding favorites. Docs administrators can choose **Change folder icon**
  in the folder menu. **Auto** suggests an icon for familiar top-level folder names.
  Choose **Folder** for a plain folder. Saved icons are shared across the organization.
- **Passwords.** Usernames, URLs, notes and password values are stored encrypted, as are
  one-time-password seeds. People reveal or copy a value, or the current TOTP code, through an
  audited workflow. The list offers inline copy-username, copy-password, copy-code and
  open-URL actions. The clipboard clears after 30 seconds.
- **Configurations, locations, domains and SSL certificates.** These include configuration
  types and statuses, network interfaces, and expiry tracking.
- **Racks.** Front and rear rack elevations, equipment, ports and cables, with space and power
  totals. Equipment can link to its documentation asset. See [docs/RACKS.md](docs/RACKS.md).
- **Live domain and certificate checks.** A daily job, plus a "Check now" button, checks TLS,
  registration (RDAP), DNS snapshots and change history, and website reachability. Results
  feed a health board and an organization home-page tile.
- **Assets.** Provider administrators define types once in Settings → Asset
  types. Start blank, use a Firewall or Network switch template, or import a
  [JSON definition](docs/ASSET_TYPE_TEMPLATES_SCOPE.md). Each organization keeps its own records and access grants.
- **Record sync.** A provider workflow can [sync batches of up to 100 records](docs/RECORD_UPSERT_SCOPE.md)
  by source system and external ID. Configuration and custom asset edits keep the previous version in History.
  The audit trail shows who changed which fields and the source of the change.
- **Organization home pages.** Each organization has a dashboard of tiles. Other Solutions,
  workflows and agents can publish their own tiles; see [docs/DASH_TILES.md](docs/DASH_TILES.md).
- **Search and agents.** Catalog search works across record types. The **Bifrost
  Documentation Agent** answers from an index of published, unrestricted documents only, and
  writes drafts that an Editor publishes after confirming. The [file hold](docs/ITGLUE_FILE_HOLD.md)
  keeps new index entries text-only and pauses screenshot descriptions. The scheduled
  job preserves its queue. Previously indexed excerpts can still include descriptions
  until those documents are reindexed. The provider-only **Bifrost Docs
  Staff Agent** finds, reviews, edits, renames and archives records across every
  organization in bulk (for example "standardize the names of our Microsoft 365 credentials"),
  showing planned changes before applying them. Its edits are revisioned like any other.
- **Exports and runbooks.** Docs Administrators, including customer administrators for
  their own organization, can export a zip of CSVs, document HTML and attachments.
  Password values can be included by anyone who can see them. Everyone sees the same
  warning before an export starts. Runbooks are a single printable HTML file without
  password values. Both are generated in the background and expire after 1–14 days.
- **Revision history.** Every edit to a document or record keeps the previous version. Anyone
  who can read the record can view its history, and Editors can restore a version. Password
  history never shows old values, but restoring brings an overwritten password back.
- **Access control and audit.** One customer default (all record types except Passwords until an administrator changes it),
  per-organization overrides and per-user grants, modelled on IT Glue's asset-type permissions. Internal staff can be limited by record type
  and organization in Settings → Staff access; Administrators are never limited. Reveals, edits, exports and access changes go to the
  audit trail.
- **IT Glue migration.** Resumable proof, bulk and delta runs use the IT Glue REST API.
  The file hold prevents attachment and image downloads. Importing password records
  requires a separate selection.
  An optional switch shows "Open in IT Glue" links until cutover.

## Linking records

In Settings → Asset types, add a **Relationship** field and choose its target
type. You can narrow Assets to a particular asset type. A required field needs a
selection on the next save, including when editing an older asset. Definitions
that reference a specific local asset type cannot be exported as portable JSON.

Choose **Rich text** for formatted asset fields. In an existing text area or a
location, domain or certificate’s Notes field, choose **Use rich text** to
enable formatting. Choose **@ Insert record** in a document or rich text toolbar
to search the current organization. Select a chip to preview the record and
choose **Expand document** or **Open record** to read it in the side drawer.

Record tables open the same drawer. Use the back arrow to return to the previous
record, the new-tab icon for a separate page, or Close to return to the table.
Selecting a document in the file tree still switches the main reader.

Related items lists each referenced record once, even when it appears several
times. Removing the last mention leaves any separately added link in place.
Names follow the current record. Deleted or inaccessible targets appear as
**Record unavailable**. A document supports up to 100 distinct linked records.

## Access model

Install the Solution globally. The provider organization's users work across every customer;
customer users only ever see their own organization.

There are three roles: `Bifrost Docs Reader`, `Bifrost Docs Editor` and `Bifrost Docs Administrator`.
Each applies to provider and customer users alike. **[docs/ROLES.md](docs/ROLES.md) has the full matrix of
what each role can do**, and the same table is shown in Settings → Customer access and Staff access.

Bifrost creates these roles if they are missing. Assign users after installation.

Customer users see the record types their organization gets (Settings → Customer access).
Each organization follows the **customer default** unless an administrator customizes it, and
individual people can be granted more. The built-in default includes all record types except
Passwords. Provider administrators can grant Passwords in Settings → Customer access. "Reset all
organizations" puts every organization back on the default. New organizations pick up the
default daily (`docs_seed_access_defaults`). See [Customer Passwords upgrade notes](docs/CUSTOMER_PASSWORDS_UPGRADE.md)
for the access changes on upgrade and how to restore intended access.

Enforcement happens in three places:

- **Table and file policies** in `.bifrost/` protect what the browser reads and writes
  directly. They scope by organization, record type and restriction. Customer file access is
  limited to the storage prefixes of the record types they are granted.
- **Workflows** run with full access, so each one checks the caller itself: organization,
  role, provider membership for cross-organization or administrative actions, restriction
  and type grants. The checks are centralised in `modules/docs_access.py`.
- **The agents** never see secret values. The Documentation Agent reads only the curated
  knowledge index. The Staff Agent's tools refuse anyone outside the provider
  organization and apply the caller's own staff limits, restriction and Editor checks.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the security and data model.

## Install

Select the target Bifrost instance and organization, then install from Git:

```bash
bifrost solution install-repo https://github.com/gobifrost/bifrost-docs.git --ref main
```

After installing:

1. Assign users to the three Docs roles.
2. Run `docs_secrets_initialize` once, as a provider Docs Administrator or platform
   administrator. It creates the encryption keyring used for password values and OTP seeds.
   Back up that secret config: without it, stored secrets cannot be decrypted.
3. Review the customer default in Settings → Customer access.

To migrate from IT Glue, follow [docs/MIGRATING_FROM_ITGLUE.md](docs/MIGRATING_FROM_ITGLUE.md).

## Upgrading to 0.4

Fresh installs open directly for the first Docs user. Docs seeds an editable
Configurations asset type and the Core and Custom Assets sidebar sections once.
In **Settings → Navigation**, a provider administrator can drag a section by
its handle to move all its items together. Drag any item within or between
sections, or focus its handle and use the up and down arrow keys. Select
**Save navigation** to apply the layout. Removing a section moves its items
to Unsectioned and leaves records and access rules intact. Deleted sections and types stay deleted.

For an existing installation, finish active IT Glue imports and record syncs
before updating. Open Docs as a provider Docs Administrator or platform
administrator and select **Upgrade now**. Other users see a waiting screen.
Refresh to reconnect to the running workflow. It verifies each copy, updates
links, history and grants, and retains the private source tables for recovery.
If verification fails, resolve the conflict and use **Retry upgrade**.
Matching rows are reused. A conflicting row is never overwritten.

On an installation that already completed the asset upgrade, the first Docs
visit publishes the verified version for table access. API-only clients can
call `docs_upgrade_status` once as a Docs user to do the same. No data is copied
again.

Configurations and other assets share `docs-assets`, with the type in
`flexible_asset_type_id` and field values in `traits`. The seeded type ID is
`07c81ea7-d387-5ea2-a7e8-11e74fe59ad9`. Existing integration payloads and
record IDs remain valid. A grant for Configurations becomes a grant for that
type ID. An old all-custom-assets grant without Configurations becomes an
explicit list of existing custom types. Review those grants when adding new
types. A new all-assets grant includes every type. Explicitly restricted
configurations now require Docs Administrator access for reads and deletes.

## Develop

The repository contains no instance binding or credentials. Bind it to a non-production
install first:

```bash
bifrost solution bind --solution <non-production-install-id>
bifrost solution start bifrost-docs
```

Checks that need no Bifrost instance:

```bash
python3 -m pytest
cd apps/bifrost-docs && npm install && npx vitest run && npx tsc --noEmit -p . && npm run build
```

To deploy, bump `version` in `bifrost.solution.yaml`, then run `bifrost solution deploy`.

| Path | Purpose |
| --- | --- |
| `apps/bifrost-docs` | React app (Bifrost design system) |
| `functions` | Workflows and agent tools; the server-side authorization boundary |
| `modules` | Shared logic: access checks, IT Glue client, migration, secrets, site checks, tiles |
| `.bifrost` | Tables, policies, claims, workflows, schedules, agent and connection manifests |
| `tests` | Python tests for workflows and modules |

## Security

Report vulnerabilities privately. See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
