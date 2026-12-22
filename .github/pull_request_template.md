## Summary

<!-- Briefly describe what this PR changes and why. -->

## Changes

- 

## Verification

- [ ] `orca plugin test .` passes
- [ ] `orca plugin validate .` passes
- [ ] Tested in Orca Desktop (`orca plugin dev watch .`) if panel UI or worker IPC changed

## Checklist

- [ ] Preserves privacy (no prompt/response text, credentials, or unrelated conversation content logged or stored)
- [ ] Respects `orca.storage` 256 KiB per-key limit and `200 KiB` panel IPC payload budget
- [ ] Updates localization keys if any UI copy/keys were added or changed
