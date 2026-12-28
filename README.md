# dsh-archive-delete

Permanently delete a session from DeepSeek Harness's sidebar. Adds **Delete Session
permanently** to the session row menu (`⋯` or right-click).

This is a real delete, not the built-in archive. Archiving only removes the row from the
list: the log, the projection cache and the workspace record all stay, and the session can
be restored. This plugin deletes them. It also works on sessions that are currently
archived.

## Usage

1. Right-click a session row in the left sidebar (or open its `⋯` menu).
2. Choose **Delete Session permanently**.
3. The confirmation dialog lists exactly what will go: session count, subagent sessions,
   log size, projection cache size, and the owning workspace.

Clicking delete on a leftover row — one whose files are already gone but which still shows
up in **Show all (including archived)** — runs *clean up leftover record* instead, which
only removes that id from the archive list and touches no files.

## What gets deleted

| Location | Action |
| --- | --- |
| `~/.dsh/sessions/<workspace>/<session-id>/` (`session.v4.jsonl.zstd` and siblings) | deleted |
| `~/.dsh/storages/session_projcache/sessions/<session-id>.json` | deleted |
| `~/.dsh/storages/workspace.json` — workspace members and pinned set | id removed |
| `~/.dsh/storages/workspace.json` — archived set | kept (see below) |
| Subagent sessions (`header.parentSession` points at it, `origin: "subagent"`) | deleted too, children first |

### Sessions that are still running

Deletion first goes through the official
`archiveSession(sessionId, { stopActivity: true })` — the same path as clicking **Stop**.
Running turns, subagents and scheduled work are stopped before any file is removed.

### What the UI shows

- The row leaves the default view (which hides archived sessions) immediately;
- **Show all (including archived)** keeps that one entry until the host restarts. The
  archived id is kept on purpose: removing it right away would put the deleted session
  back into the default list;
- No page reload, so the sidebar does not flash. If you deleted the session you currently
  have open, you get a hint to start a new one.

## Install

```sh
# from a local directory
dsh plugin --profile desktop add <path-to-this-plugin>

# or from npm
dsh plugin --profile desktop add dsh-archive-delete
```

Restart the host after installing.

## Uninstall

```sh
dsh plugin --profile desktop remove dsh-archive-delete
```

Uninstalling does not bring deleted data back.

## Limits

- Session ids must look like `session-<uuid>`; anything else is rejected.
- Only touches session data under `~/.dsh` (override with `DSH_HOME`), never other files.
- If an id exists neither on disk nor in the records, `plan` returns `missing` instead of
  failing, and the UI offers *clean up leftover record*.
- Deletion is irreversible. There is no trash can or undo.

## Development

```sh
npm test        # node --test, behavioural tests for lib/engine.js
```

Three source files:

- `lib/engine.js` — the deletion engine in plain Node. `plan()` builds the list, `apply()`
  carries it out. No host dependency, unit-testable.
- `lib/index.js` — host half. Registers `/__dsh-archive-delete/{plan,delete}` and talks to
  the workspace registry.
- `lib/client.js` — client half. Registers the menu item, draws the dialog, sends requests.

Chinese documentation: [README.zh.md](./README.zh.md).

## License

MIT.
