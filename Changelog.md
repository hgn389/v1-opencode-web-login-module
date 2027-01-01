# Changelog

## 1.1.3 (2027-01-01)

- Preserve existing input declarations when editing a provider without changing its input checkboxes.
- Allow selecting non-text inputs without forcing Text on; reject an empty selection before submission.
- Stop inserting text output declarations while editing input types and allow empty output lists in backups.

## 1.1.2 (2027-01-01)

- Add per-model input capability checkboxes for Text, Image, Audio, Video and PDF. All input types are selected for newly added or discovered models.
- Preserve model capabilities through editing, provider import and export; validate capability declarations before writing configuration.
- Preserve existing output capability declarations and unrelated model settings.

## 1.1.1 (2026-12-30)

- Managed IP certificates serve HTTPS on the configured gateway port (4096 by default) and reserve port 80 for ACME validation and redirects.
- The chat model picker loads large catalogs faster by transferring compressed data and reusing recent results after checking the active provider configuration for the same session and workspace.
- Fixed the provider editor getting stuck after Save. It tracks the submitted job across reconnects, ignores stale status responses, and keeps errors visible in the dialog.
- OpenCode v1 now has time to restart before the module verifies a provider change. Verification retries temporary catalog failures. After a rollback, the module checks the restored provider state.
- Manual saves now enforce the same limits as imports. Edits and removals protect both the default model and the small model. Changing a provider endpoint clears the old environment key reference.
- Batch imports check for conflicting provider IDs in a single OpenCode v1 catalog request.
- Saving or importing an OpenCode v1 provider activates it in provider filters while preserving unrelated entries and exact rollback.
- Provider restarts run asynchronously so administration status requests remain responsive while OpenCode restarts.
