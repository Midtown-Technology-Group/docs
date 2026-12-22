# Customer Passwords access upgrade

The built-in customer default excludes Passwords. The daily customer access
workflow removes the organization-wide Passwords grant when an organization is
marked as following the default and its grants match the previous built-in
default. New organizations using the built-in default start without Passwords.
Saved customer defaults, organization overrides, personal grants, and provider
access continue to apply.

## Review and restore customer access

1. In **Settings → Customer access**, record the saved default, organization
   overrides, and personal grants you intend to keep. As a provider administrator,
   run the read-only `docs_customer_access_defaults` workflow. Review organizations
   with a non-empty `passwords_review_reason`. Each result gives the organization
   name, ID, and its current organization-wide record types. The workflow flags
   Passwords grants whose access mode is unconfirmed, as well as grants marked
   as following the built-in default whose record types differ from the old
   default. Automatic reconciliation leaves those grants in place.
2. For a flagged organization, use your approved access records to decide what
   it should retain. Save the intended record types as custom access, keeping
   Passwords only if authorized. Select **Use the customer default** only if
   that default matches the intended access for the entire organization.
3. As a provider administrator, run `docs_seed_access_defaults` with
   `dry_run=true` to see how many organizations need reconciliation. Run it
   without dry-run to apply the default immediately, or wait for the daily run.
4. Grant Passwords to the smallest intended audience. In **Customer access**,
   add Passwords to the specific person, to a selected organization's custom
   record types, or to the saved customer default if every organization following
   that default should have access. Keep the other selected record types when
   saving. Check access with a granted customer account and one without a grant.

## Rollback

If an intended grant is missing, restore that grant in **Customer access**.
Before a software rollback, resolve any flagged organization that is marked as
following the default, then save the desired customer default explicitly,
including an empty default if appropriate. Older versions otherwise restore the
broader built-in default when their reconciliation runs. After rolling back,
reconcile and compare the saved default, overrides, and personal grants with the
values recorded before the upgrade. Verify access with a granted account and
one without a grant.
