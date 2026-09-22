# Merging `development` into `main`

> **Read this first.** Before you merge `development` into `main`, run this on `main`:
>
> ```bash
> git revert b75474f
> ```
>
> If you skip it, the merge will succeed with no conflicts and `main` will silently keep
> the old code layout. Details below.

## Why this note exists

On 2026-09-17, PR #2 (`fix/restructure` → `main`) was merged into `main` by mistake — it was
meant for `development`. It was rolled back with a revert commit:

| commit    | what it is                                                     |
| --------- | -------------------------------------------------------------- |
| `0cb3df7` | the accidental merge of PR #2 into `main`                        |
| `b75474f` | the revert that undid it — currently the tip of `main`            |
| `f385342` | the restructure work itself, safe on `fix/restructure`            |

A revert undoes the **files**, not the **history**. `0cb3df7` is still in `main`'s ancestry,
so git will forever believe that `f385342` — and the other commits that merge carried in,
`be56fcf` (CI + prettier) and `c9a0d1b` (nvm version) — are already merged into `main`.

## What goes wrong if you forget

Run these against the current `main`; all three are read-only:

```bash
git log --oneline main..fix/restructure | wc -l   # 0        -> git thinks there is nothing to bring
git merge-base main fix/restructure               # f385342  -> it IS the merge base
git merge-tree --write-tree main fix/restructure  # e5a22d5  -> the OLD tree, no src/
```

So a later `development` → `main` merge does one of two things, and **neither one reports an
error**:

- **`development` sits at `f385342`** (fast-forward) — git says `Already up to date.` and GitHub
  says _"There isn't anything to compare."_ `main` gets nothing.
- **PR #3 created a merge commit** — the merge base becomes `f385342`. Files the restructure
  _added_ (`src/**`) were deleted on `main` by the revert and are unchanged on `development`, so
  the merge keeps them **deleted**. Files the restructure _removed_ (`index.js`, `services/**`,
  `utils/**`) were restored on `main` and are absent on `development`, so the merge keeps them
  **present**. Clean merge, zero conflicts, old layout.

The same applies to the GitHub Actions workflow and the prettier config from `be56fcf`.

## The procedure

When `main` is actually due to receive the restructure:

```bash
git checkout main
git pull origin main
git revert b75474f     # "Reapply 'Merge pull request #2 ...'"
git push origin main

# then merge development as normal
```

If `main` is protected against direct pushes, use a branch and a PR:

```bash
git checkout -b reapply-restructure main
git revert b75474f
git push origin reapply-restructure
```

Lost the sha? It is the one revert commit on `main`:

```bash
git log --oneline main | grep -i 'Revert "Merge pull request #2'
```

**Do this at merge-back time, not before** — reverting the revert early puts the restructure
straight back onto `main`, which is exactly what the rollback undid.

## How to check it worked

```bash
git rev-parse main^{tree}
# -> fa4e77b1edd32c0ee24baf90b34b1a6fc4c8a23f   (the PR #2 tree)

git log --oneline main..development
# -> lists the real pending work instead of nothing
```

On GitHub, `main`'s file listing should show `src/` and no `services/`.

## Why not fix it some other way

Squashing or rebasing so `development` gets new SHAs does not clear the trap: `c0e5c84` is
_also_ an ancestor of `main`, and the revert stripped `be56fcf` and `c9a0d1b`'s files too, so a
later merge would fight over the CI and prettier files instead. Reverting the revert is the
standard cure (`git help revert-a-faulty-merge`) and the only one that leaves a truthful history.

## When to delete this file

Once the reapply commit is on `main`, the trap is gone for good. Delete this file in that same
PR.
