---
id: BAZ-141
title: "An update installs what was checked"
status: done
created: 2026-12-09
release: v0.90.0
---

# BAZ-141 — An update installs what was checked

## Outcome

Found on 2026-12-09, when **Update now** from 0.89.0 to 0.89.1 failed with npm's `ETARGET`: AWS
had published `@aws-sdk/credential-provider-ini@3.973.35`, which asks for
`credential-provider-http@^3.972.91`, four minutes before that version itself, and npm, with a
list of versions it had kept, found none. The update put 0.89.0 back as it should, and a retry
worked. The cause was that a release named ranges, so every install and update chose its own
versions of some 400 packages at that moment: a slip of any publisher broke it, and what was
installed was never quite what had been checked. The owner's word: "ship it".

## Scope

- The published package carries `npm-shrinkwrap.json`, the whole tree of the packages it
  depends on, those for other systems included. npm installs from it whenever the registry says
  a package has one, which it does by itself on publishing: the update, the installer and
  `npm install -g` alike, an update carried out by an older release too.
- `pnpm shrinkwrap` writes it from the CLI's dependencies, keeping what is locked (`--fresh`
  resolves every package again); `pnpm version-packages` writes the new version into it.
- `apps/cli/test/shrinkwrap.test.ts` refuses one that is not of the package's dependencies and
  version, a package from another registry or without its checksum, and a package needed by
  another that is not in it.
- The pack smoke test installs from a stand-in registry, as an update does (npm ignores the
  shrinkwrap of a file named on its own), and checks that every package is the version the
  shrinkwrap names. The stand-in registry says whether a package has one, as npm's does.
- After publishing, `pnpm after-publish` checks that npm says the release has one, and that the
  update from the release before installed exactly that tree.

## Limits

- A fix in a dependency reaches an install with the next release of Bazilion, not before.
- The tree is resolved by npm, from the same ranges as pnpm's lockfile, which the unit and
  browser suites run on: the two can differ in a package that neither names. What the package
  installs is what the pack smoke test, the install check and the after-publish check ran.
