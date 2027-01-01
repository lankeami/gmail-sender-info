---
name: release
description: Create a new release for gmail-sender-info. Generates a date-based manifest version, lands the manifest.json bump on main through a PR, then tags exactly that commit as v<manifest version> and creates a GitHub release. The tag and the manifest version always match.
allowed-tools: Bash(git *), Bash(gh *), Bash(date *), Bash(echo *), Read, Grep, Edit
---

# Create Release

Create a release for **gmail-sender-info**. There is exactly one version string, `<version>`, and it is used everywhere:

- `manifest.json` `"version"`: `<version>`
- Git tag and GitHub release: `v<version>`

**Invariant:** the tagged commit's `manifest.json` has `"version": "<version>"`, where the tag is `v<version>`. Never create a tag or release that breaks this. If any check below fails, stop and report; do not tag.

**Every release run commits the manifest bump.** Each run produces exactly one commit on `main`, `chore: release <version>`, whose only change is `manifest.json` `"version"` set to `<version>`, and the tag goes on that commit. Never tag or release an existing commit without this bump commit, even if nothing else changed (releases `v20261230.1858` through `v20261231.1452` were tagged without a bump and left `manifest.json` at `2026.1111.1030`).

## Generate version

1. Run `echo "$(date +%Y).$((10#$(date +%m%d))).$((10#$(date +%H%M)))"` to produce `<version>` (e.g. `2026.214.1230`, or `2026.1102.956` at 09:56). Chrome requires 1-4 dot-separated integers each 0-65535 with no leading zeros, so the date is split and each part is written as a plain number.

## Pre-flight checks

2. Verify the working tree is clean (`git status --porcelain`; untracked files outside the repo's tracked paths may be ignored). Abort on uncommitted changes to tracked files.
3. Verify you are on `main`, then `git pull --ff-only origin main`.
4. Read the current `"version"` from `manifest.json`. Abort unless `<version>` is strictly greater, comparing each dot-separated part numerically (the Chrome Web Store rejects an upload whose version is not higher than the last).
5. Abort if tag `v<version>` already exists locally or on origin (`git ls-remote --tags origin v<version>`), e.g. two releases in the same minute. Wait a minute and regenerate.

## Version bump (via PR; never commit to main directly)

6. Create branch `release/<version>` from `main`.
7. Edit `manifest.json`: set `"version"` to `<version>`. Change nothing else.
8. Commit: `chore: release <version>`. Push the branch.
9. Open a PR titled `chore: release <version>` and merge it remotely with `gh pr merge --squash --delete-branch` (wait for required checks if the merge is blocked; abort if they fail).
10. `git checkout main && git pull --ff-only origin main`.

## Verify and tag

11. Verify `HEAD` is the bump commit and carries the version:
    - `git log -1 --format=%s HEAD` starts with `chore: release <version>` (the squash merge appends ` (#<pr>)`).
    - `git diff --name-only HEAD^ HEAD` is exactly `manifest.json`.
    - `git show HEAD:manifest.json` has `"version": "<version>"`.
    Abort if any check fails; do not tag a commit without the matching bump.
12. Create an annotated tag on that commit: `git tag -a v<version> -m "v<version>"`.
13. Re-check the invariant against the tag itself: `git show v<version>:manifest.json` must contain `"version": "<version>"`. If it does not, delete the local tag and abort.
14. Push the tag: `git push origin v<version>`.

## Generate release notes

15. Find the previous tag: `git describe --tags --abbrev=0 v<version>^` (tags before this skill used the older `vYYYYMMDD.HHMM` format; that is fine as a starting point). Collect `git log <prev-tag>..v<version> --oneline`. If there is no previous tag, use all commits.
16. Group commits by prefix:
    - **Features**: commits starting with `feature`, `feat`, `add`
    - **Fixes**: commits starting with `fix`, `bugfix`
    - **Other**: everything else (omit the `chore: release` commit itself)
17. Create the GitHub release: `gh release create v<version> --verify-tag --title "v<version>" --notes "<notes>" --latest`.

## Post-release

18. Report the release URL and confirm: tag `v<version>` ↔ `manifest.json` `<version>`.
