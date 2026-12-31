# Roles and permissions

Generated from `apps/bifrost-docs/src/lib/roleMatrix.ts`. The same tables are in Settings → Customer access.

## At a glance

| Role | Organizations | View & reveal passwords | Create, edit & delete | Restricted records | Export data | Audit trail | Access, settings & migration |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Customer Reader | Own | Granted types | — | — | — | — | — |
| Customer Editor | Own | Granted types | Granted types | — | — | — | — |
| Customer Administrator | Own | Granted types | Granted types | ✓ | ✓ | Own | — |
| Provider Reader | All* | ✓ | — | — | — | — | — |
| Provider Editor | All* | ✓ | ✓ | — | — | — | — |
| Provider Administrator | All | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

* Every organization and record type, unless an Administrator limits them in Settings → Staff access.
Granted types: the record types granted in Settings → Customer access. Passwords and racks each need their own grant.

## Every permission

### Records

| Action | Customer Reader | Customer Editor | Customer Administrator | Provider Reader | Provider Editor | Provider Administrator |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Browse and search records | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| See restricted records | — | — | ✓ | — | — | ✓ |
| Create and edit records, attachments and related items | — | ✓ | ✓ | — | ✓ | ✓ |
| Edit restricted records | — | — | ✓ | — | — | ✓ |
| Check a domain or certificate now | — | ✓ | ✓ | — | ✓ | ✓ |
| View history (earlier versions) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Restore an earlier version | — | ✓ | ✓ | — | ✓ | ✓ |

### Racks

| Action | Customer Reader | Customer Editor | Customer Administrator | Provider Reader | Provider Editor | Provider Administrator |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Create, move and delete racks, equipment and cables | — | ✓ | ✓ | — | ✓ | ✓ |
| Change the shared hardware library | — | — | — | — | ✓ | ✓ |

### Passwords

| Action | Customer Reader | Customer Editor | Customer Administrator | Provider Reader | Provider Editor | Provider Administrator |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Reveal and copy passwords and one-time codes | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Change password values | — | ✓ | ✓ | — | ✓ | ✓ |

### Documents

| Action | Customer Reader | Customer Editor | Customer Administrator | Provider Reader | Provider Editor | Provider Administrator |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Create and edit drafts | — | ✓ | ✓ | — | ✓ | ✓ |
| Delete documents | — | ✓ | ✓ | — | ✓ | ✓ |
| Publish drafts | — | ✓ | ✓ | — | ✓ | ✓ |
| Archive or restore documents in bulk | — | ✓ | ✓ | — | ✓ | ✓ |

### Exports

| Action | Customer Reader | Customer Editor | Customer Administrator | Provider Reader | Provider Editor | Provider Administrator |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Print a runbook (no password values) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| See other people's runbooks | — | — | ✓ | — | — | ✓ |
| Export data, including password values | — | — | ✓ | — | — | ✓ |

### Administration

| Action | Customer Reader | Customer Editor | Customer Administrator | Provider Reader | Provider Editor | Provider Administrator |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Read the audit trail | — | — | ✓ | — | — | ✓ |
| Manage asset types | — | — | — | — | — | ✓ |
| Run site checks for every record | — | — | Own organization | — | — | ✓ |
| Grant customer record-type access | — | — | — | — | — | ✓ |
| Limit staff to record types or organizations | — | — | — | — | — | ✓ |
| Change settings and navigation | — | — | — | — | — | ✓ |
| Publish dashboard tiles | — | — | — | — | — | ✓ |
| Run the IT Glue migration and OTP-seed import | — | — | — | — | — | ✓ |

## Notes

- Customer users act only in their own organization and only on the record types granted to them in Settings → Customer access. Passwords and racks each need their own grant.
- Provider users work across every organization and record type, unless an Administrator limits them in Settings → Staff access. Administrators are never limited.
- Restricted records, and their files, are visible only to Administrators; the same goes for editing or publishing them.
- Customer Administrators see only Exports, Runbooks and their organization's audit trail on the Administration page. Settings, access, navigation, asset types and migration are provider-only.
- Platform administrators can do everything.
- Reveals, edits, restores, password changes, exports and access changes are recorded in the audit trail. Password history never shows old values.
