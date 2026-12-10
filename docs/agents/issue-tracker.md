# 🗂️ Issue tracker: GitHub

> Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Contents

1. [Conventions](#conventions)
2. [Pull requests as a triage surface](#pull-requests-as-a-triage-surface)
3. [Skill phrases](#skill-phrases)
4. [Wayfinding operations](#wayfinding-operations)

---

## Conventions

### Everyday commands

| Action | Command |
|---|---|
| **Create an issue** | `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies. |
| **Read an issue** | `gh issue view <number> --json number,title,body,labels,comments` |
| **List issues** | `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] \| {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters |
| **Comment on an issue** | `gh issue comment <number> --body "..."` |
| **Apply / remove labels** | `gh issue edit <number> --add-label "..."` / `--remove-label "..."` |
| **Close** | Post the explanation with `gh issue comment <number> --body "..."`, then `gh issue close <number>`. |

> [!WARNING]
> On an already-closed issue, `gh issue close --comment` drops the comment and still exits 0.

### Sub-issues

- **`gh` 2.94+:** `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` afterwards.
- **Older `gh`:** `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in **Blocking** below).
- **Without sub-issues:** put `Part of #<parent>` at the top of the child body.

### Blocking

GitHub's **native issue dependencies** are the canonical, UI-visible representation.

- **`gh` 2.94+:** add an edge with `gh issue create --blocked-by <n>,<n> ...` or `gh issue edit <child> --add-blocked-by <blocker>`.
- **Older `gh`:** `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, _not_ the `#number` or `node_id`).
- **Without dependencies:** fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body.
- A ticket is **unblocked** when every blocker is closed.

**Count open blockers**
- `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by` (open blockers only; `0` means startable).
- `gh issue view <n> --json blockedBy` also lists closed blockers, so filter it: `--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`.

### Which repo

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

> [!IMPORTANT]
> File issues only into the user's own repo. Never file into `mattpocock/skills` (the repo these skills come from) unless the user owns it. In a fork, `gh` can default to the upstream parent, so before the first `gh issue create` of a session, check the target with `gh repo view --json nameWithOwner` and confirm it with the user if it is not their repo.

---

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents:

| Action | Command |
|---|---|
| **Read a PR** | `gh pr view <number>`, then `gh pr view <number> --comments` (off a TTY, `--comments` prints only the comments, not the body), and `gh pr diff <number>` for the diff |
| **List external PRs for triage** | `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] \| select(.author_association \| IN("OWNER","MEMBER","COLLABORATOR") \| not) \| {number, title, author: .user.login, author_association, labels: [.labels[].name]}'` |
| **Comment / label / close** | `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close` |

> [!NOTE]
> GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr view 42` and fall back to `gh issue view 42`.

---

## Skill phrases

| When a skill says… | Do this |
|---|---|
| "publish to the issue tracker" | Create a GitHub issue. |
| "fetch the relevant ticket" | Read it as in **Read an issue** above. |

---

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

| Operation | How |
|---|---|
| **Map** | A single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --label wayfinder:map`. |
| **Child ticket** | An issue linked to the map as a GitHub sub-issue (see [Sub-issues](#sub-issues)). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev. |
| **Blocking** | See [Blocking](#blocking) under Conventions. |
| **Frontier query** | List the map's open sub-issues with no assignee and no open blocker, in map order; the first wins. See the command below. Without sub-issues, read the children from the map's task list instead, and drop any with an assignee or an open issue in its `Blocked by` line. |
| **Claim** | `gh issue edit <n> --add-assignee @me`, the session's first write. |
| **Resolve** | `gh issue comment <n> --body "<answer>"`, then `gh issue close <n>`, then append a context pointer (gist + link) to the map's Decisions-so-far. |

**Frontier query command**

```sh
gh api --paginate repos/{owner}/{repo}/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'
```
