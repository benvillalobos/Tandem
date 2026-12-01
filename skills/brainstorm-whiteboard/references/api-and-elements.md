# Agent reference: actual prototype API and native elements

This reference describes this skill's validator and local protocol, not the
entire Excalidraw API. Rendering/editing uses pinned Excalidraw 0.18.1.
Use [the executable cookbook](editing-cookbook.md) for ordinary authoring.
Native elements are the foundation for flows **and UX sketches**; no Mermaid,
HTML, SVG or image input is accepted by `edit`.

## Connection, topics and versions

Start with `node scripts\whiteboard.mjs serve`, keep the owned command running,
and use its printed URL. `GET /health` returns
`{service:"optional-whiteboard/v1",instanceId,url,pid,memoryOnly:true,defaultTopicId}`.
Verify that identity when reusing an existing URL. Restart loses all RAM topics,
working states and seals. Explicit `serve --import "<backup-directory>"`
loads checksummed drawing exports into a new instance with new seals, not the
old history.

All JSON operations below require:

```text
Content-Type: application/json
x-whiteboard-instance: <instanceId returned by health>
```

`GET /projects` needs the instance header and returns
`{defaultProjectId,projects:[{projectId,name,goal,defaultTopicId}]}`.
`POST /projects` takes `{name,goal}` and returns the new project with an empty
Main topic. Names trim to 1-100 characters; goals trim to 1-2000 characters.

`GET /topics` returns `{defaultTopicId,topics:[{topicId,projectId,name}]}`.
Pass `?projectId=...` to list only that project's topics and its default topic.
`POST /topics` takes `{name,projectId?}` and returns 201 `{topicId,projectId,name}`.
An omitted project ID uses the fixed `default-project`, not the browser selection.
Unknown project IDs fail explicitly. Topic names trim to 1-80 characters.
Projects and topics support list/create/reorder, not rename/delete/archive/merge.
The `projects` and `topics` server-sent events keep both dropdowns up to date.

`POST /projects/reorder` takes `{expectedOrder:[projectId,...],order:[projectId,...]}`.
`POST /topics/reorder` also requires `projectId`; both arrays contain only that
project's topic IDs. Each order must be a complete permutation of its current
list. Stale `expectedOrder` returns 409. Missing, duplicate or foreign IDs return
422. A successful response is the full project or topic catalogue, respectively.
Both operations save before broadcasting; failed saves roll back. Array order
is authoritative, including when a default item moves. Default IDs, ownership,
drawings, versions and question revisions never change.

With `serve --state-file`, project metadata and topic ownership persist alongside
drawings, exact seals, drafts, question guides and the unanswered question queue
in format 3. Formats 1 and 2 migrate without changing existing drawing versions,
topic IDs, guide contents or guide revisions. Format 1 gains a default project.
Older runtimes reject format 3 rather than silently dropping the question queue.
Back up the exact state file before upgrading/restarting; do not edit it while
the service is running.

Send `topicId` explicitly on every content request. Omission is compatibility
for the fixed original `default` topic (Main), **never the human's selected page**.
An unknown/invalid topic fails. Each topic has its own working state and seals;
native element IDs may repeat on other topics. Store `(topicId, versionId)`
together at handoff. Cross-topic target/comparison versions fail.

One opaque `versionId` identifies content. Content-changing edits get a new ID;
no-op edits keep it. `seal` captures under that same ID, not another revision
channel. Old unsealed states are not retained. Every new topic starts with an
empty seal. Sealing is neither approval nor locking, source saving or an agent
invocation. Human and agent use the same content engine.

## Requests and responses

| HTTP | Request | Successful response |
| --- | --- | --- |
| `POST /read` | `{topicId,target?:"latest"|exactSeal,compareTo?:exactSeal,includeImage?:boolean}` | `{topicId,topicName,versionId,sealed:true,scene,hasUnsealedChanges,compareTo?,changes?,image?}` |
| `POST /edit` | `{topicId,expectedVersionId,operations,expectedLatestSealedVersionId?}` | `{topicId,topicName,versionId,scene,latestSealedVersionId,hasUnsealedChanges,sealedCount,effects}` |
| `POST /seal` | `{topicId,expectedVersionId}` | `{topicId,topicName,versionId,sealed:true,hasUnsealedChanges:false}` |
| `POST /snapshot` | `{topicId,target?:"latest"|exactSeal}` | `{topicId,topicName,versionId,sealed:true,hasUnsealedChanges,image}` |
| `POST /apply` | `{topicId,expectedVersionId,operations?:[],actions?:[],includeImage?:boolean}` | `{topicId,versionId,sealed:true,effects:{added,changed,removed},image?}` |
| `GET /questions?topicId=...` | Instance header | `{topicId,revision,paths,questions}` |
| `POST /questions` | `{topicId,expectedRevision,paths?:[],questions?:[]}` | Updated question data with its new revision |
| `GET /queued-questions?projectId=...&topicId=...` | Instance header; optional stable-ID filters | `{revision,questions:[...]}` for all matching unanswered user questions |
| `POST /queued-questions` | `{id,projectId,topicId,text,anchor:{elementId:null|string,x,y}}` | Full updated queue, saved before broadcast/response |

### Unanswered question queue

This queue contains **user-authored, unanswered** questions, not the answered
highlight guides at `/questions`. No model call, chat notification, answering,
resolution, task state or drawing edit occurs. There is only append and read.

`GET /queued-questions` defaults to **all projects and topics**. Optional
`projectId` and `topicId` filter by stable identity, never label or current
browser selection. Unknown or mismatched project/topic filters fail explicitly.
Like other JSON operations, it requires `x-whiteboard-instance` from `/health`.

The CLI verifies health and supplies that header:

```powershell
node scripts\whiteboard.mjs queued-questions --url http://127.0.0.1:59083/
node scripts\whiteboard.mjs queued-questions --url http://127.0.0.1:59083/ --project "<projectId>" --topic "<topicId>" --out "<questions.json>"
```

Each returned question has:

```json
{
  "id": "question-<client-uuid>",
  "projectId": "<stable-project-id>",
  "topicId": "<stable-topic-id>",
  "text": "<original user text>",
  "anchor": { "elementId": "<native-id-or-null>", "x": 400, "y": 240 },
  "createdAt": "<ISO timestamp>",
  "projectName": "<display context>",
  "topicName": "<display context>",
  "status": "unanswered",
  "position": { "x": 400, "y": 240, "missingElement": false }
}
```

Anchor coordinates are the original scene-space fallback. With `elementId`,
`position` follows the current working element's rotated top-right corner in
that exact topic, even if another topic reuses its native ID. Without an element,
the position is the clicked canvas point. If an anchor was removed (including
while the composer was open), its text/ID/fallback survive and
`missingElement:true` is explicit. Scene edits do not revise a question.
The UI overlays markers; they are not native drawing objects and do not appear
in drawing seals or PNG exports.

POST requires an explicit project/topic pair and a client-generated stable ID.
Text must be nonblank and at most 10,000 characters; original whitespace is
retained. A retry of the same ID and exact content returns the existing queue
without duplicating it or changing its timestamp/revision. Reusing an ID with
different content returns 409. This protects retries after a lost response.
Failed disk writes roll memory back and return an error before any broadcast.
The composer retains unconfirmed text and its ID until save or explicit cancel.
The queue has its own opaque revision, separate from guide and drawing revisions.
All subscribed tabs receive the full queue on `queued-questions` SSE, including
on subscription; ordinary topic events keep current-topic markers following
their native anchors.

The queue is durable only with `--state-file`, using the same save-before-response
transaction and exclusive writer lock as drawings. Format 3 stores it under
`queuedQuestions`; no separate queue file, reseed, seal or migration of answered
guides is needed. Browser-local, unsubmitted question text is not server state.

### Compact reads

`read` also accepts `format: "compact"` and optional `ids: ["element-id"]`.
It returns `elements` (IDs, text, geometry, container and connector endpoints)
and the full `elementCount`, without `scene`. The version, sealed and pending
flags retain their normal meaning. Unknown requested IDs fail with 404.

`format: "changes"` requires `compareTo` and omits the scene, returning only
the exact baseline-to-target changes. Full native reads remain the default.
Images always capture the full addressed topic, even on a targeted read.

### Questions and named paths

A path is `{id, elementIds}`. A question is
`{id,label,answer,elementIds?:[],pathIds?:[]}` with at least one highlight.
Question reads preserve literal `elementIds`, add read-only
`resolvedElementIds` (the literal IDs plus named path members) and explicit
`missingElementIds` if later diagram edits removed references.
Read-only projection fields are ignored on update, so changing an answer and
writing it back cannot turn path members into permanent literal IDs.

Updates replace only the supplied list (`paths` or `questions`) and validate
the final combined state. Unknown paths/elements, duplicate IDs and stale
`expectedRevision` fail without changing data. Previously referenced elements that were later removed remain explicitly
missing without blocking unrelated question/answer edits. New references must
name existing elements. Question revisions are separate
from drawing versions: changing an answer does not edit or seal a diagram.
Question data is sent on a topic's `questions` server-sent event, including on
subscription, so connected views update without rebuilding or reloading.

### Combined apply and proof

`apply` requires a settled, sealed handoff. It rejects stale IDs or pending
drafts, validates either a whole native batch or authoring actions, then applies
and seals synchronously before rendering that exact version. See the
[short edit loop](editing-cookbook.md#short-edit-loop) for action schemas.
If image generation fails, the error includes `committed` with the successful
sealed receipt. Retry the image only, never the successful batch.

`scene` is `{elements:[...],files:{},appState:{viewBackgroundColor:"#ffffff"}}`.
`image` is `{topicId,versionId,dataURL:"data:image/png;base64,...",width,height}`.
PNG covers the whole addressed sealed topic, not selection, viewport, all
topics or editor chrome. It uses the same captured-seal rendering as
`read(includeImage:true)` and fits within a 4096-pixel longest side.

`read`/`snapshot` default to latest **sealed** content. If working edits are
newer, return the previous seal and `hasUnsealedChanges:true`, not the live
draft and not a pending-work error. Exact sealed reads are repeatable.
`compareTo` must be an exact seal in the same topic; direction is baseline ->
target. Missing/unsealed target/baseline is an error, never a fallback or empty
diff. A later seal/edit during PNG rendering cannot retarget the captured image.
The pending flag describes the state at capture, not at asynchronous completion.

`changes` and edit `effects` have this shape:

```json
{
  "added": [{ "id": "new-note", "type": "text" }],
  "removed": [],
  "changed": [
    { "id": "label", "fields": [{ "path": "text", "before": "Draft", "after": "Discuss" }] }
  ]
}
```

Added/removed entries contain full elements (abbreviated above). Nested changed
fields use dotted paths; absent values appear as `null`. Text, geometry, style,
points/pressure, metadata and bindings are factual content. Camera/selection and
native bookkeeping are excluded; visible layer changes are reported as
`zOrder`. These are **not intent, approval or human/agent attribution**.

### Atomic edit operations

```json
{
  "topicId": "<actual-topic-id>",
  "expectedVersionId": "<actual-current-working-id>",
  "operations": [
    { "op": "add", "element": { "id": "note", "type": "text", "x": 80, "y": 350, "width": 220, "height": 23, "text": "Standalone question" } },
    { "op": "update", "id": "existing-label", "set": { "text": "Discuss" } },
    { "op": "remove", "id": "explicit-obsolete-note" }
  ]
}
```

Use only IDs that actually exist/are unused as appropriate; this illustrates the
three operation kinds, not a batch to send blindly. Add/update allow optional
zero-based `position` in the layer array. Add defaults to append. Update cannot
set `id` or `type`; text updates also set `originalText` unless supplied explicitly.
Unknown operation/element fields, missing IDs and duplicate additions fail.

The whole batch is validated against its final relationships before any commit.
Remove associated references in the **same batch**; intermediate ordering can
temporarily reference a new object added later in that batch. Unchanged objects
keep their IDs and content. No full-board replace or automatic ID regeneration.
Optional `expectedLatestSealedVersionId` also guards the current latest seal;
the human Reset control uses it. No public reset/fit method is introduced.

Use an edit's returned working ID for your next edit/seal. If another peer has
unsealed work beyond the seal you read, do not overwrite it. On 409, obtain the
next handoff and reconcile instead of pasting a newer ID into an old proposal.

### CLI

From the skill directory:

```powershell
node scripts\whiteboard.mjs health --url "<printed-url>"
node scripts\whiteboard.mjs topics --url "<printed-url>"
node scripts\whiteboard.mjs create-topic --url "<printed-url>" --json '{"name":"UX discussion"}'
node scripts\whiteboard.mjs read --url "<printed-url>" --topic "<topicId>" --json '{"includeImage":true}'
node scripts\whiteboard.mjs edit --url "<printed-url>" --topic "<topicId>" --input edit.json
node scripts\whiteboard.mjs seal --url "<printed-url>" --topic "<topicId>" --json '{"expectedVersionId":"<returned-working-id>"}'
node scripts\whiteboard.mjs snapshot --url "<printed-url>" --topic "<topicId>" --json '{"target":"<exact-seal>"}'
node scripts\whiteboard.mjs inspect --url "<printed-url>" --topic "<topicId>" --ids "<element-id>"
node scripts\whiteboard.mjs read --url "<printed-url>" --topic "<topicId>" --format changes --compare-to "<exact-seal>"
node scripts\whiteboard.mjs apply --url "<printed-url>" --topic "<topicId>" --input batch.json --out proof.png
node scripts\whiteboard.mjs questions --url "<printed-url>" --topic "<topicId>"
node scripts\whiteboard.mjs set-questions --url "<printed-url>" --topic "<topicId>" --input questions-update.json
```

`--input` reads UTF-8 JSON; `--json` accepts inline JSON. `--topic` must agree
with a `topicId` already in the body. Responses print JSON; CLI errors exit
nonzero with the HTTP status/message. There is no agent-specific SDK requirement.
There is **no** Mermaid request type, public live-draft read, or file routing.

## Native object fields: complete accepted inventory

All adds require `id`, `type`, finite `x`, `y`, `width`, `height`.
Dimensions must be nonnegative; stable nonempty IDs are at most 200 characters.
Supported types are exactly:
`rectangle`, `diamond`, `ellipse`, `text`, `line`, `arrow`, `freedraw`, `frame`.
Every other type/unknown field is rejected. Coordinates are scene units, not
pixels in a particular zoom. Elements are ordered back-to-front.

The table gives safe native authoring values and actual defaults. Some advanced
native fields are accepted/pass-through but not deeply validated; that is **not**
a promise of all upstream behaviors. Use the cookbook's tested subset for
normal edits rather than inventing unsupported structures.

| Fields | Values / defaults / enforcement |
| --- | --- |
| `id`, `type`, `x`, `y`, `width`, `height` | Required as above. Update IDs/types are immutable; use explicit remove/add only when appropriate. |
| `angle` | Finite radians, default `0`. Geometry helpers intentionally require unrotated rectangles. |
| `strokeColor`, `backgroundColor` | Strings, defaults `"#1e1e1e"` / `"transparent"`. Use valid native CSS colors. |
| `fillStyle` | `solid` (default), `hachure`, `cross-hatch`, `zigzag`. |
| `strokeStyle` | `solid` (default), `dashed`, `dotted`. |
| `strokeWidth`, `roughness`, `opacity` | Finite; defaults `2`, `0`, `100`. Stroke width >= 0; opacity 0-100. |
| `groupIds` | Array of strings, default `[]`; deepest to outermost. Preserve native groups; they are not shape-label/connector bindings. |
| `frameId` | Default `null`; when truthy must reference an existing `frame`. Frame ancestry cannot cycle. |
| `boundElements` | Default/`null` normalize to `[]`; `{id,type:"text"|"arrow"}` entries require matching existing object type and reciprocal relationship. Sorted by ID canonically. |
| `roundness` | Default `null`; optional native roundness object is pass-through. Cookbook uses unrounded rectangles. |
| `seed` | Finite native drawing seed, default `1`. |
| `isDeleted` | Default `false`; `true` is rejected. Use a remove operation instead of tombstones. |
| `link` | Default `null`; native link data is pass-through, not an external-content import. |
| `locked` | Boolean, default `false`. The API is an explicit content editor, not a lock-authorization system; helpers respect locks. |
| `customData` | Optional JSON object; preserve unrelated metadata. Helpers use only their own namespaced connector declaration. |
| `text`, `originalText` | Required string `text` for text objects. `originalText` defaults to text; keep the two consistent. |
| `fontSize`, `fontFamily`, `lineHeight` | Finite; text defaults `20`, `2`, `1.15`. Size/line height > 0. `2` is the tested normal font; other finite font IDs are not universally qualified. |
| `textAlign`, `verticalAlign` | Text defaults `left` / `top`; safe native choices `left|center|right`, `top|middle|bottom`. Alignment values are not separately enum-validated. |
| `containerId` | Text default `null`. Truthy references must be to a rectangle, diamond, ellipse or arrow with reciprocal bound-text entry. |
| `autoResize` | Text boolean, default `true`. Cookbook labels use fixed allocated width (`false`) and explicit line breaks; this is not an automatic layout engine. |
| `points` | Required for line/arrow/ink: array of up to 30000 finite `[dx,dy]` pairs relative to element `x/y`. Keep width/height consistent with point extent. No Bezier/semantic path input. |
| `pressures`, `simulatePressure` | Ink defaults `[]` / `true`. Pressures are finite numbers, flag boolean. Physical stylus behavior is unqualified. |
| `startBinding`, `endBinding` | Line/arrow defaults `null`. Reciprocal native endpoint binding is supported for **arrows**: `{elementId,focus,gap}` needs finite focus/gap, an existing bindable target and reciprocal arrow entry. Lines must remain unbound in this validated subset. Helpers use declared center anchors (`focus:0`, nonnegative gap). |
| `startArrowhead`, `endArrowhead` | Start default `null`; end defaults `"arrow"` on arrows, otherwise `null`. Native arrowhead values are pass-through; cookbook uses `null` / `"arrow"`. |
| `elbowed` | Arrow boolean, default `false`; advanced elbow geometry is not handled by the safe helpers. |
| `fixedSegments`, `startIsSpecial`, `endIsSpecial` | Accepted native elbow fields; special flags boolean. Segment payload is pass-through, not a general routing API; helpers reject this case. |
| `name` | Optional native frame label, pass-through. It does not create source/project ownership. |

The only accepted bookkeeping fields are `version`, `versionNonce`, `updated`,
`index`, `lastCommittedPoint`. Supplied values are normalized/ignored, not
independent public version channels. They never substitute for `versionId`.
Camera/selection are not element fields and are not accepted as edit fields.
Scene assets remain `files:{}`; no raster/HTML/SVG/iframe/embeddable imports.

### Relationships to declare explicitly

For a label `label-A` on `box-A`:

```json
{
  "boxExcerpt": { "id": "box-A", "boundElements": [{ "id": "label-A", "type": "text" }] },
  "labelExcerpt": { "id": "label-A", "containerId": "box-A" }
}
```

These are **excerpts**, not complete adds. The cookbook emits complete payloads.
Bound text must point back to its container. The native text containers supported
by the validator are rectangle/diamond/ellipse/arrow, not frame/ink/line.

An arrow endpoint binds only to rectangle/diamond/ellipse/text/frame; its target
must list `{id:arrowId,type:"arrow"}` in `boundElements`. Every target arrow entry
must in turn name it in start/end binding. A group or nearby position is not a
substitute. There is no semantic association inferred by the board.

For explicit deletion, remove the node, its requested associated label/arrows
and their reciprocal references together. Do not silently delete nearby ink,
standalone annotations or other group members. Frames and groups do not imply
cascading removal. The tested helper rejects complex geometry it cannot preserve.

## Limits and honest failures

| Status | Meaning |
| --- | --- |
| 400 | Invalid operation parameters/JSON/topic/name/target; snapshot accepts only its target plus topic identity. |
| 403 | Wrong service instance or loopback origin. |
| 404 | Unknown topic or unavailable/unsealed/cross-topic target/baseline. No fallback. |
| 409 | Stale working/latest-seal precondition; response includes current topic/working ID for diagnosis, not permission to replay. |
| 413 | Request exceeds 2 MiB. |
| 415 | JSON content type required. |
| 422 | Invalid native fields, IDs, operation, dimensions, references or scene limits. Whole edit is rejected. |
| 503 | Captured PNG rendering unavailable; ordinary native read still works. |
| 500 | Unexpected service failure; not a successful empty drawing or fallback. |

At most 3000 elements per scene, 30000 points per stroke/path, native-only
assets, 4096-pixel PNG longest side. Rendering needs installed Edge on Windows
or prepared Playwright Chromium/`WHITEBOARD_BROWSER_CHANNEL` elsewhere.
The service owns no source files, workflow phases or library-pack installation.
Board state is memory-only unless a state file is explicitly configured.
No production RAM-retention budget, physical
pen/touch or Claude Code/Codex runtime qualification is claimed.
