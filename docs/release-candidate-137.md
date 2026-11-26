# Release Candidate Gate (#137)

The automatic-import threshold remains the single constant `minimumAutomaticImportVersion` in
`packages/open-science/agent-package-capabilities.mjs`. Development verification uses the agreed
temporary value `1.3.6`; the local build used for phase-two work reports `1.3.5`, so it must not be
described as a release candidate that satisfies the threshold.

The boundary cases are covered by the automatic-import tests: `1.3.5` is below the threshold,
`1.3.6` is equal, `1.3.7` is above, and an unknown version is blocked. These simulated version
values are test inputs only. Before release, replace the temporary value with the actually shipped
minimum, rerun the same four cases against the release candidate, and update the stable README
guidance together with the real cross-version evidence in `docs/compatibility-119.md`.
