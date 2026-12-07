---
"aws-emulator-launch": patch
---

The README says that the package's declarations need `@types/node`, and names the `AwsEmulatorConnection` and `AwsClientConfig` types `awsClientConfig()` takes and returns. `AwsEmulatorFileError`'s documentation no longer says a missing certificate raises it, since only an unreadable file, or a config or credentials file without the region or a key, does.
