# Optional SOP review details

A technician opening “New employee onboarding” should be able to see who maintains it, which version they are following, and when someone last confirmed the steps still work. An editor should be able to find every overdue SOP they own. Today a Word header can carry this information, but it often disappears when pasting the document body.

## Example

**Published · v3.2 · Owner Maya Chen**  
Reviewed 1 October 2026 by Alex Kim · Next review 1 April 2027

## Suggested behavior

- Reuse the existing draft, published and archived states. Show “Review overdue” separately when the next review date passes. Keep the published procedure available.
- Let editors enter an optional version label such as 3.2 when migrating or publishing. Keep revision history for individual edits and restores. Saving a spelling fix should not force a version change.
- Choose an owner with access to the document. The owner is accountable for maintenance. Assigning ownership grants no access.
- A “Mark reviewed” action records the signed-in reviewer, timestamp and reviewed revision in the audit history. A reviewer can confirm the current SOP without editing it. Subsequent content changes show “Changed since review” until someone checks it again.
- Let the reviewer choose the next review date. Leave it blank for documents with no review schedule. Filter the document list by owner, overdue, due soon, or never reviewed. Apply existing organization and restricted-document permissions to every result.

Start with optional fields and filters. Decide separately whether specific folders need mandatory reviews, reminders, or independent approval. A checklist in the SOP describes the steps. Completion evidence for an individual onboarding belongs on that ticket.
