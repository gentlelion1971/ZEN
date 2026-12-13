# One-time source migration (historical)

The application source is already on `develop`. Do not repeat the archive upload. The following notes describe the original transfer procedure.

The development container cannot reach GitHub directly to run git push. The connected GitHub API supports individual file writes, not direct transfer of a local binary archive. The initial runtime code and tests are already committed to develop.

The owner can transfer the prepared ZEN-source.zip once through the GitHub web upload page on the develop branch. The import workflow verifies the exact pinned SHA-256 digest and 278 expected entries, rejects symlinks and conflicting files, commits the extracted source to develop without a force push, and runs the application build and acceptance checks on three platforms. The main branch is not changed.

The archive is 1,144,787 bytes and its SHA-256 is de5ccbb50408ca33ea2e4866239bd88fba8f20761ddbba6ef2f4148ff155158e. It contains application source and synthetic fixtures, not an installer, model weights, personal databases or historical logs. Privacy screening is preliminary. The repository is public; review visibility and the archive before uploading. The ZIP is removed from the current tree by the importer, but remains in Git history. Do not upload a different archive under this name.

First runtime CI: https://github.com/gentlelion1971/ZEN/actions/runs/49046089441 (Windows, Ubuntu, macOS passed). Application CI is not evidence of a completed build until the source is present and its build steps actually run. Real desktop and model tests remain separate release gates.
