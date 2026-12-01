# Host packaging and maintenance

Technical setup and checks for this standalone skill. Normal usage is in the
[README](../README.md); native HTTP/CLI contracts are in the
[API reference](api-and-elements.md).

## Host packaging

There is one canonical skill/runtime folder. Each repository catalog lists only
`brainstorm-whiteboard`, with source `./skills/brainstorm-whiteboard` resolved
from the repository/marketplace root.

| Host | Repository catalog | Manifest inside the skill folder | Skill path |
| --- | --- | --- | --- |
| Claude Code | `.claude-plugin/marketplace.json` | `.claude-plugin/plugin.json` | `./` |
| Codex | `.agents/plugins/marketplace.json` | `.codex-plugin/plugin.json` | `./.` |

Both skill paths resolve to this folder's own `SKILL.md`. Codex's legacy
resolver rejects the empty relative tail in `./`, hence the different spelling.
References, helpers, build inputs, demo media and license stay within the plugin.
There are no provider backends, MCP servers, hooks or automatic service startup.

For an existing checkout containing the catalogs, register it from its
repository root, then install `brainstorm-whiteboard@tandem-skills`:

```powershell
claude plugin marketplace add .
# Or, for Codex:
codex plugin marketplace add .
```

Claude Code also supports local loading without a marketplace:

```powershell
claude --plugin-dir "<skill-folder>"
```

For hosts without plugin support, copy the complete folder using the host's
documented standalone-skill method. An agent with local file access can instead
be asked to read `<skill-folder>\SKILL.md`; this is manual loading, not automatic
discovery. Avoid installing both forms in one host and duplicating the skill.

A source-only offline copy still needs prepared dependencies, built assets and
a suitable browser. Otherwise `npm ci` requires registry access. Generated
`node_modules`, fonts and build output are not shipped as source.

### Format authorities and qualification

Claude Code:
[manifest reference](https://code.claude.com/docs/en/plugins-reference),
[marketplaces](https://code.claude.com/docs/en/plugin-marketplaces),
[local loading](https://code.claude.com/docs/en/plugins/create.md).

Codex compatibility follows pinned official source:
[manifest/path resolution](https://github.com/openai/codex/blob/05c08d76552371400d273d4539c2a116d6340755/codex-rs/core-plugins/src/manifest.rs),
[marketplace roots/sources](https://github.com/openai/codex/blob/05c08d76552371400d273d4539c2a116d6340755/codex-rs/core-plugins/src/marketplace.rs),
[skill roots](https://github.com/openai/codex/blob/05c08d76552371400d273d4539c2a116d6340755/codex-rs/core-plugins/src/loader.rs),
[plugin commands](https://github.com/openai/codex/blob/05c08d76552371400d273d4539c2a116d6340755/codex-rs/cli/src/plugin_cmd.rs),
[marketplace commands](https://github.com/openai/codex/blob/05c08d76552371400d273d4539c2a116d6340755/codex-rs/cli/src/marketplace_cmd.rs).

Native validation, installation, discovery and live-agent use remain
unqualified. Structural package tests do not establish host activation.
Claude Code provides these additional native checks from a repository checkout:

```powershell
claude plugin validate .
claude plugin validate .\skills\brainstorm-whiteboard
```

## Release-version metadata

Root `package.json` is the single Tandem release-version source. Plugin versions
are checked copies, not a separate release channel. After an intentional root
version change, maintainers run from the repository root:

```powershell
node scripts\sync-skill-plugins.mjs
node scripts\sync-skill-plugins.mjs --check
node --test tests\skill-plugins.test.mjs
```

These are repository-only commands. Standalone `npm test` does not need the
Tandem root or its version script.

## Standalone checks

From the skill folder:

```powershell
npm run check
npm test
npm run build -- --outDir dist-test
node scripts\prove.mjs --out "<evidence-directory>"
```

Browser proofs need the same PNG/browser prerequisites as runtime setup.
Each proof starts its own isolated RAM service and closes owned service/browser
resources; it does not adopt an existing board. Output is an explicit test
export, not board persistence. No live model is invoked.

For a focused proof, build its expected output directory first:

| Coverage | Build command | Proof command |
| --- | --- | --- |
| Reset/Fit and conflicts | `npm run build -- --outDir dist-controls` | `node scripts\prove-controls.mjs --out "<evidence-directory>"` |
| Exact whole-topic snapshots | `npm run build -- --outDir dist-controls` | `node scripts\prove-snapshot.mjs --out "<evidence-directory>"` |
| Topic isolation and routing | `npm run build -- --outDir dist-topics` | `node scripts\prove-topics.mjs --out "<evidence-directory>"` |
| Project ownership, goals, switching and draft guards | `npm run build -- --outDir dist-projects` | `node scripts\prove-projects.mjs --out "<evidence-directory>"` |
| Header geometry while typing/saving and responsive Seal overflow | `npm run build -- --outDir dist-header` | `node scripts\prove-header.mjs --out "<evidence-directory>"` |
| Project/topic drag and keyboard ordering, peers, failures and restart persistence | `npm run build -- --outDir dist-reorder` | `node scripts\prove-reorder.mjs --out "<evidence-directory>"` |
| Drawing-toolbar collapse, native lock, focus and responsive layouts | `npm run build -- --outDir dist-toolbar` | `node scripts\prove-toolbar.mjs --out "<evidence-directory>"` |
| Underlined text links, modifier navigation, native link edits and metadata preservation | `npm run build -- --outDir dist-links` | `node scripts\prove-text-links.mjs --out "<evidence-directory>"` |
| Native restoration and real drafts | `npm run build -- --outDir dist-native-sync` | `node scripts\prove-native-sync.mjs --out "<evidence-directory>"` |
| Native recipes, branches and UX | `npm run build -- --outDir dist-authoring` | `node scripts\prove-authoring.mjs --out "<evidence-directory>"` |
| Live question data, named paths and answer panels | `npm run build -- --outDir dist-test` | `node scripts\prove-questions.mjs --out "<evidence-directory>"` |
| Unanswered question capture, native menus, draft/failure recovery, markers/list, peer updates, stable anchors, read CLI and same-port persistence restart | `npm run build -- --outDir dist-queued` | `node scripts\prove-queued-questions.mjs --out "<evidence-directory>"` |

The queued-question proof records a real interaction video as well as screenshots.
It needs Playwright's ffmpeg helper; install it only if the proof reports it missing
(`npx playwright install ffmpeg`). Questions in that proof are isolated fixtures,
never notes written into a live human board.

### Persistent-board upgrade

Unanswered questions use saved format 3. Read formats 1/2, preserve projects,
working drafts, exact seal IDs/content and guide revisions, and add an independent
`queuedQuestions` record. Never restart an older writer against format 3.
Before a supported same-port restart, verify service/instance/PID ownership,
back up the exact live state bytes, stop only that owned service, check its lock
owner is gone before removing a stale lock, and start with the same `--state-file`.
Compare every pre-existing project/topic/board/guide after restoration, not just
counts or the latest seal. Keep active editing/conflicted tabs untouched; inspect
the updated build in a separate verification tab. Old tabs will need an explicit
reload after their unsent work has been recovered, because instance IDs change.
Deployment must use the host's supported persistent service mechanism.

### Editor projections

The synchronization proof distinguishes the installed native projection from
authoritative scene/version data. Untouched mounts, view-only controls and
remote updates must not publish restoration as edits; real human geometry,
stroke and ink must still produce protected drafts. Path origins and points
must remain in the same coordinate basis.

Catalogue updates in the editor come from the ordered server-sent events, not
reorder HTTP responses, which may arrive after a newer peer update.

Excalidraw paints link icons into its canvas, so text links use a view-only
projection. Keep URLs available to the native selected-text link editor and
restore projected URLs before comparing, submitting, resetting or downloading
content. A viewing-only change must never clear a stored link.

Native tests can verify bindings, stable IDs, immutable seals and preserved
data, not semantic intent or visual quality. Inspect the exact sealed PNG
according to the [visual authoring guide](visual-authoring.md); disclose when
image tools cannot perform that review.

Native restoration marks empty text as deleted. Exclude these tombstones from
the editor projection before canonical validation, without rewriting the saved
draft or its seals.

To serve an explicit development build:

```powershell
npm run build -- --outDir dist-preview
node scripts\whiteboard.mjs serve --assets dist-preview
```

This starts a separate empty RAM board. It does not migrate or repair another
running board; restarting loses that instance's working content and seals.
