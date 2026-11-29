---
"@leyman/configs": minor
---

`c8rc.json` sets `"check-coverage": true`, so c8 exits with 1 below its 100% thresholds. Without it, c8 printed the summary and exited with 0 at any coverage, unless `--check-coverage` was passed as well.
