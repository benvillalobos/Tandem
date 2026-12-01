# Brainstorm whiteboard

An optional, Excalidraw-powered visual companion to chat. **Both the human and
the agent can draw, edit, annotate and seal versions as peers.** Show an idea
with a sketch or spatial change when it is easier than typing; the agent reads
the visual and refines the same native objects with you.

Chat stays self-contained: the board supports the conversation, but opening it
is never required to understand an answer. This standalone skill complements
Tandem; it does not replace the framework or require its installation.

## Demos

Automated replays of actual native UI/API edits, not live LLM sessions or
real-human recordings.

### Diagram: add a missing branch

Add and seal a "Request changes" branch. The agent reads the new structure
without replacing it.

![An editable review flow gains a human-added Request changes branch, which is sealed and read by the agent.](media/diagram.gif)

### UX: show the change directly

Rename, move and mark a layout; refine it without losing those changes.
This editable concept is not a working website.

![A native settings sketch is edited and annotated, then refined without losing the user's changes.](media/ux.gif)

### Sketch: start with visual input

Share a spatial sketch. The added clarifying question is illustrative;
the original ink stays intact.

![A spatial sketch becomes shared visual input, with a clarifying question added while the original marks remain.](media/sketch.gif)

## Get started

### Make the skill available to your agent

For a published repository source containing the marketplace catalogs:

```powershell
# Claude Code
claude plugin marketplace add microsoft/Tandem
claude plugin install brainstorm-whiteboard@tandem-skills

# Codex with plugin-command support
codex plugin marketplace add microsoft/Tandem
codex plugin add brainstorm-whiteboard@tandem-skills
```

Only this skill is selected, not all repository skills. Alternatively, copy
**this entire folder**, including metadata, references, media and `LICENSE.txt`,
using your host's standalone-skill installation method. See
[host packaging and local-folder options](references/maintenance.md#host-packaging)
for existing-checkout registration and direct local loading.

**Native Claude Code/Codex installation and activation remain unqualified.**
The formats follow official host documentation/source. The board needs no
Copilot or Excalidraw account; the chosen agent retains its normal access and
tool-permission requirements.

### Prepare and start the board

Plugin discovery does **not** install dependencies, build the editor or start
a service. With **Node 24.15+ or Node 26+**, npm and registry access, run from
the installed or copied skill directory:

```powershell
npm ci
npm run build
node scripts\whiteboard.mjs serve
```

Open the printed `http://127.0.0.1:<port>/` in a modern browser and keep the
command running. Reuse that board for the conversation; Ctrl+C stops it.

For a project that needs to resume after restart, use a fixed port and an explicit
state file whose parent directory already exists:

```powershell
node scripts\whiteboard.mjs serve --port 59083 --state-file "<project-directory>\board-state.json"
```

This opt-in mode saves projects and goals, acknowledged edits, pending drafts,
sealed versions, topic IDs, and question guides together before responding. It restores them on startup.
User-authored unanswered questions are saved with them, independently of drawing seals.
The header says **Saved to disk**. Do not combine it with `--import` or edit the
file while serving. A `.lock` file prevents concurrent writers. After an abrupt
termination, verify its PID is no longer running before removing the stale lock.
Corrupt state and failed writes are reported, never replaced with an empty board.
Browser edits that have not reached the server are still only in that tab.

PNG snapshots need installed Edge on Windows, or prepared Playwright Chromium
elsewhere (`npx playwright install chromium` after `npm ci`). The agent also
needs image-reading tools to interpret snapshots; otherwise it must disclose
that visual review was not performed.

## Use it alongside chat

> Help me compare two retry strategies. Explain the trade-offs in chat and use
> Brainstorm whiteboard if an editable sketch helps. I may move or mark the
> sketch to show what I mean.

Either peer can start the visual. Choose a topic, edit native shapes, labels,
connectors or ink, then **Seal version** when sharing a stable handoff.
The agent reads that exact seal and its factual changes, explains its
interpretation in chat and preserves your input when refining. Sealing is not
approval and does not trigger an agent automatically.

### Projects own topics

Choose **Project**, then **Topic**. A project's goal stays visible above its topics.
Open either dropdown and drag a row's grip to reorder it. With the grip focused,
**Alt+Up/Down** moves it by one position. Topic order stays within its project.
The insertion line marks the gap where the item will land. Scroll with the wheel
while holding it, or hold it near the list's top or bottom to scroll automatically.
Order is shared across tabs and saved across restarts in disk-backed mode.
Reordering never switches the current drawing or changes its zoom, draft or seals.
**More** holds **New project**, **New topic**, **Fit diagram**, **Reset to latest sealed**,
and the storage/revision details. It overlays the canvas rather than growing the
header. Escape or clicking outside closes it. **Seal version** appears immediately
left of **More** only while the current topic has unsealed changes. Sealing hides
the button and restores its keyboard focus to More; there is no redundant Sealed label.
When the toolbar cannot fit it, **Seal version** moves inside **More** instead
of adding a row. A fixed-size spinner shows saving without moving controls or
the canvas. Save status remains available to screen readers and in its tooltip.
**New project** asks for a name and goal and creates an empty Main topic.
**New topic** belongs to the selected project. Switching projects preserves
acknowledged drafts and seals, remembers the last topic in that tab, and keeps zoom.
Switching waits for active editing and unsent changes, just like topic switching.

The **Minimize drawing toolbar** button sits immediately left of the native lock
control. It hides the drawing tools while leaving **Expand drawing toolbar** and
the lock available. It preserves the active tool, selection, zoom, and drawings.
The collapsed state stays with the current browser tab across topic switches.

Linked text is underlined instead of showing a separate external-link arrow.
**Ctrl+click** (or **Command+click** on macOS) opens its destination directly.
Plain clicks still select and edit the text. Keyboard users can focus a link and
press Enter. This viewing layer leaves saved URLs, drafts and seals unchanged.

Saved boards from before projects migrate into **Main project** without changing
any topic, drawing, version, or question. The format is now version 3; older
whiteboard builds must not write it. Drawings and questions remain scoped by stable
topic IDs, independently of the visible project selection.

Agents can use `projects`, `create-project --json '{"name":"Name","goal":"Goal"}'`,
`topics --project "<projectId>"`, and `create-topic --project "<projectId>"`.
Content commands still address `--topic` explicitly. Omitting a project on topic
creation uses the fixed default project, never the human's current selection.

## Questions and faster edits

### Collect unanswered questions

Right-click a node or blank canvas and choose **Ask a question**. The native
menu's existing actions stay available. Enter your question and **Save question**
(or Ctrl/Command+Enter). An element-linked question follows that stable element
ID; a canvas question stays at the clicked position. A compact **?** marker
double-clicks open; focus it and press Enter or Space for keyboard access.
If the linked element disappears, the question remains at its original position.

The **Questions** button beside **Library** lists unanswered questions across
projects, with project/topic context and **Revisit** navigation. From the drawing,
Shift+F10 or the Context Menu key starts a question for the selected element,
or the viewport center. The Questions panel also offers **Ask a question**.
Escape dismisses the panel or expanded note and restores focus.

Escape or **Keep draft** in the composer keeps unsaved text in this tab.
Reopen **Questions → Resume unsaved question** to continue. Topic/project
changes wait until that draft is saved or explicitly cancelled. Cancelling
nonempty text asks before discarding it; leaving the page warns about a draft.
Failed saves keep the text and show an error, never a success marker.
Unsaved drafts are not yet on disk; saved questions are durable when the
header's More menu says **Saved to disk**. No question sends a chat message,
calls a model, generates an answer, or changes the existing answered guides.

When the human asks the coordinator to read their queued questions, run from
this skill folder (use the actual board URL):

```powershell
node scripts\whiteboard.mjs queued-questions --url http://127.0.0.1:59083/
```

This read-only command lists **all projects/topics**, not just the visible
page. Optional `--project "<projectId>"` and `--topic "<topicId>"` filter by
stable IDs; `--out "<questions.json>"` also saves the result. It includes
question text, IDs, project/topic names, anchor/fallback coordinates, current
position, missing-element status, and creation time. The HTTP equivalent is
`GET /queued-questions` with the instance header from `/health`; see the
[API reference](references/api-and-elements.md#unanswered-question-queue).

### Existing answered guides

The **Question** dropdown highlights the relevant boxes and arrows without
moving the camera. Its **Answer** panel opens separately over the canvas.
**Show all** restores editing. These view changes never recolor saved drawings
or change a seal.

Questions and named highlight paths are runtime data, updated through
`questions` and `set-questions`. Connected tabs receive updates immediately.
There is no rebuild or reload for a new question, revised answer, or path.
They remain in memory unless `--state-file` is used, which saves them with the drawings.

For agents, `inspect` returns a compact element index, `read --format changes`
returns only the difference from an exact seal, and `apply` runs a guarded
native/authoring batch, seals it and saves its matching PNG in one command.
The [editing cookbook](references/editing-cookbook.md#short-edit-loop) gives
the shortest workflow and the `addBranch` / `moveRow` helpers.

### Open exported topics in a new instance

For an explicitly exported directory with a `manifest.json` and checksummed
Excalidraw files:

```powershell
node scripts\whiteboard.mjs serve --import "<backup-directory>"
```

This verifies the files and preserves topic names, topic IDs and native
element IDs. It creates **new seals** in a **new service instance**; it does not
reconstruct old seal history or add autosave. The original board stays running.
Optional `--questions-file "<catalog.json>"` seeds a topic-ID-to-questions map
from separately saved question data.
`questions --url "<url>" --topic "<topicId>" --out "<guide.json>"` saves a
topic's questions and named paths. Restore it with `serve --import
"<backup-directory>" --guides-file "<guide.json>"`; this file may also contain
an array of saved topic guides.

## Essential limits

- **Memory only by default:** without `--state-file`, stopping or restarting the service loses every working
  drawing and seal. Requested downloads are exports, not autosave or restoration.
- Native editable objects are supported, not arbitrary Excalidraw fields or
  imported HTML/SVG/raster content. Geometry helpers reject unsupported edits.
- The agent interprets meaning; object differences do not establish intent.
  Preserve pending peer work and use guarded edits, not blind replacements.
- Browser/API checks do not qualify native-host activation, live-agent
  portability or physical pen/touch. Source setup is not zero-setup.

## Further reading and license

- [Agent instructions](SKILL.md): activation, topics, peer handoffs and controls.
- [API and native elements](references/api-and-elements.md): supported contracts.
- [Editing cookbook](references/editing-cookbook.md): executable native recipes.
- [Visual authoring](references/visual-authoring.md): composition and exact-image review.
- [Host packaging and maintenance](references/maintenance.md): formats, versions and checks.

This skill is [MIT-licensed](LICENSE.txt). Its editing/rendering engine is
[Excalidraw](https://github.com/excalidraw/excalidraw), also
[MIT-licensed](https://github.com/excalidraw/excalidraw/blob/master/LICENSE).
Retain the license when copying the folder; dependencies and bundled fonts
retain their own notices.
