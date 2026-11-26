# Science package compatibility acceptance (#119)

This records the real cross-version acceptance run for the phase-two session package
compatibility slice. The run used disposable profiles on macOS `darwin-arm64` on 2026-11-26.
The full JSON result and exported packages remain outside the checkout so this document does not
carry profile files or credentials.

## Tested builds

| Build | Version | Source identity | Entry point |
| --- | --- | --- | --- |
| Phase-two candidate | `1.3.5` | `02316ee4216f81f276cffd4de9ebd44ea4a3cca7` | CLI `tools call`, stdio MCP client |
| Phase-one fixed build | `1.3.4` | `8c522bcbd78cc44910acbccb23fe26789290bd5b` | CLI `tools call`, three stdio MCP groups |
| Published older CLI | `1.3.0` | release source SHA `2debab4aa82389bff0dddbe43e0849227438a436` | CLI `session import`, `session status`, `artifacts list`, `artifacts download` |

The 1.3.0 executable reported `1.3.0`; its bundled runtime is Node `22.23.4`. The verifier host
reported Node `v24.22.2` for the candidate and phase-one CLI processes.

## Package checks

The same session data was exported through the phase-one and phase-two CLIs. The phase-two output
has the gzip comment `AIPOCH Open-Science session package.` and the phase-one control output has
no gzip comment. Both pairs retained the same member names, schema version, `requiredFeatures`,
session records, and object bytes. The finalized-Artifact pair also retained the `report.md`
content with SHA-256
`884148bae3d8e45079df737ad0dfbf36d703b0935ab3f4ac693ac7a326c80611`.

| Package sample | No-comment control | Commented candidate |
| --- | --- | --- |
| Fixture export without finalized Artifact | `1bd99c7887f1e5353b171bde5d3dc1c43a6aa880adc6c5e120359b1247d2ff1a` | `3eba51a5c0ba13b8c7615c527650366408bbee0a480ff0b6549702ae0c479ee4` |
| Export with finalized `report.md` | `38c3d4aca837fcfd777eb311bc0e54d4ed78ab1e07a587a8e8579ef716cfc761` | `2967512ce08fa0a80231842f8d80b88a9c11f1bac2ce3f37cfda4c23e4e6f8bb` |

The manifest key ordering differs between the two historical exporters, but the manifest schema
version and required features are equal. The difference is not treated as a package incompatibility.

## Directional import results

Every successful import below returned the original title `Published research`, output
`The mean is 14.`, and one readable `report.md` Artifact of 32 bytes with the SHA-256 above.

| Direction | Project ID | Session ID | Result |
| --- | --- | --- | --- |
| New package -> published 1.3.0 CLI | `import-e5b251cd-898e-4f73-b9c6-ba87dbf0e541` | `import-f19345bc-9365-4955-801b-e55ef2d7b2b7` | `session status`, `artifacts list`, and `artifacts download` passed |
| New package -> phase-one Core/Research MCP | `import-f3e91a6e-fce5-4a39-9bca-2a5ce1a79ebc` | `import-aa325354-6d6e-46de-b5c5-4e6458c86228` | Core import, Research `get_session`, Artifact list/download passed |
| No-comment old package -> phase-two CLI | `import-4631977c-a06f-43ba-a062-87a0d54d4f75` | `import-c46e4b36-8c30-494a-a328-b9d688c0cb30` | CLI import, `get_session`, Artifact list/download passed |

The 1.3.0 import command returns top-level `projectId` and `sessionId` only. Its `session status`
response confirms the imported title, output, idle state, and `artifactCount`; that response does
not expose a `readOnly` field. The read-only result recorded for this direction therefore follows
the import contract and is explicitly marked as such in the raw result. No newer task completion
fields were assumed for the older CLI.

## Phase-one MCP group isolation

The fixed phase-one build reported `1.3.4` for each real stdio server. After reconnecting, the
following group boundaries were observed:

- `open-science-core` exposed `import_session`, `list_artifacts`, and `download_artifact`.
- `open-science-research` exposed `get_session` and did not expose `import_session`.
- `open-science-literature` did not expose `import_session`.

The Core MCP imported the commented package, and the Research MCP read the resulting read-only
Session and downloaded the original Artifact. The Literature MCP was connected and included in
the `tools/list` isolation assertion.

## Acceptance conclusion

The required real-version compatibility paths passed on the tested platform: 1.3.0 can import the
new package through its supported CLI path, the fixed phase-one three-group MCP build can import
and read it through Core/Research, and the phase-two candidate can import the no-comment package
produced by the older path. No compatibility defect was found.
