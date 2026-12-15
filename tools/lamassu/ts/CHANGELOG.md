# lamassu

## 0.1.1

The first published version. npm never reuses a version number, and `0.1.0` was published and unpublished under this name by its previous owner, so this release is `0.1.1`.

### Minor Changes

- 83bb522: First release: an authorization gate that checks every row before the application sees it. Policies are plain data in a small closed language, written with a typed builder or imported from a file, and checked against a published JSON Schema. A gate loads the facts rules read in batches, tier by tier, only for rows that still need them; deny rules always win, and a rule whose facts are missing or null never grants access; `explain` returns verdicts naming the deciding rule. A policy's rules also derive the scope of rows a principal may see, which `lamassu/postgres` translates into SQL for pages and counts, and writes are authorized on exactly the columns they change before your own client applies them. `lamassu/testing` checks a data layer against the policy under any test runner. It implements version 0.1 of the lamassu specification.
