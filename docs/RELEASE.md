# Office Documents releases

GitHub Actions builds macOS arm64 and Windows x64 archives from the same commit. Each build starts the packaged helper and checks the `driver_status` stdio response. Running the [Plugin candidates workflow](https://github.com/ling-stack-org/ling-plugin-office-documents/actions/workflows/release.yml) with no `release_tag` produces development artifacts.

For an open-source release, select the source commit and run the workflow with `release_tag` set to the stable tag matching the plugin version. The workflow verifies an arm64 `OfficeDriver.app` with an ad-hoc signature, including its bundle resources and Apple Events entitlement, and a self-contained unsigned x64 .NET 8 executable on Windows. The same checks are available locally on the corresponding platform:

```sh
LING_PLUGIN_RELEASE_PROFILE=open-source LING_PLUGIN_RELEASE_TAG=v0.1.2 corepack pnpm package:mac
```

For a release with a platform publisher certificate, sign the native item in `dist/office-driver`, set `LING_PLUGIN_RELEASE_TAG` to the matching stable tag, and run `node scripts/stage-runtime.mjs darwin arm64` or `node scripts/stage-runtime.mjs win32 x64` on the corresponding target. The default `platform-signed` profile checks `LING_PLUGIN_DARWIN_TEAM_ID` on macOS or `LING_PLUGIN_WINDOWS_SIGNER_SHA256` on Windows.

Publish the two platform archives and SHA-256 sidecars under the tag pointing to the exact build commit. Record the platform signature status and the native release checks in the English release notes. With Excel available, open a local fixture workbook and call `list_sessions` and `read_ranges` with the packaged helper. Verify that text cells return JSON strings and numeric cells return JSON numbers. The archives carry source-commit provenance. Submit the tag, source commit, and archive digests to the [official Ling catalog](https://github.com/ling-stack-org/ling-stack/blob/main/docs/design/integrations/plugin-independent-packaging.md). Ling signs the catalog and verifies the package separately from platform publisher signing.
