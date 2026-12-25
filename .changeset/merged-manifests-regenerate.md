---
"populate-files": minor
---

A manifest with merge conflicts, and the unsigned files it lists, are generated again without `force`. An unsigned file that both sides list with different hashes is overwritten. Any other must still match its hash. `populateFile` keeps the entries of other files, and one that both sides don't list the same is recorded as out of date, to be generated next. Before, a manifest with conflicts was refused as invalid.
