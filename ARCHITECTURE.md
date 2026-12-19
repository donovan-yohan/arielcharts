# ArielCharts architecture

This document describes the implemented repository architecture at the time of
writing. It is a map of durable boundaries, not a substitute for the detailed
invariants in [docs/context-map.md](docs/context-map.md). For local setup and
commands, use [README.md](README.md); for work rules, use [AGENTS.md](AGENTS.md).

## System at a glance

ArielCharts is a pnpm monorepo for local-first Mermaid workspaces. The root route restores one browser-owned Yjs document from IndexedDB and makes no room or server connection. Mermaid source is canonical; rendered SVG, structural editing affordances, and most workspace interaction state are derived from it. Explicit sharing or confirmed room creation for an agent atomically promotes the complete local workspace into one protected online room, where browser peers and MCP clients collaborate through the server-owned Yjs document.

```mermaid
flowchart LR
  Browser["Browser"] --> Web["Next.js web app\napps/web"]
  Web --> Local["Local Yjs document\nIndexedDB"]
  Browser -->|"share or confirmed agent setup\nPOST /api/rooms { bundle }"| Server
  Browser -->|"online room cookie: HTTP history/access"| Server
  Browser -->|"online room cookie: Yjs WebSocket"| Server
  Agent["MCP client"] -->|"Bearer sessionId.roomKey\nPOST /mcp"| Server

  subgraph Server["Node.js server · apps/server"]
    Router["HTTP routes + WebSocket upgrade"]
    Access["RoomAccessService"]
    Mcp["Modern MCP handler"]
    Manager["SessionManager"]
    Router --> Access
    Router --> Mcp
    Router --> Manager
    Mcp --> Manager
  end

  Manager --> Store["LevelDB\nsnapshot + revision journal"]
  Access --> Store
```

## Stack and workspace

| Area | Technology | Responsibility |
| --- | --- | --- |
| Package management | pnpm 10.15; Node.js 24+ | Root workspace scripts and reproducible dependency installation. |
| Browser | Next.js 16, React 19, TypeScript | Local IndexedDB workspace, protected online session route, and rendering. |
| Editor and collaboration | CodeMirror 6, Yjs, y-codemirror.next, y-websocket | Collaborative source editing, cursor/presence transport, and document convergence. |
| Diagram workspace | Mermaid, mermaid-ast, React Flow | Mermaid SVG rendering; scoped flowchart and sequence editing controls. |
| Server | Node.js HTTP, `ws`, Yjs protocols, Zod | HTTP/WebSocket ingress, access checks, session lifecycle, and MCP schemas. |
| Storage | LevelDB | Encoded Yjs session snapshots, access records, and immutable per-diagram history. |
| Agent interface | `@modelcontextprotocol/node` and `@modelcontextprotocol/server` | Modern, room-scoped MCP tools over `POST /mcp`. |

| Workspace | Owns |
| --- | --- |
| `apps/web` | Next.js routes and browser workspace. `session-workspace.tsx` coordinates Yjs, CodeMirror, rendering, and local UI. |
| `apps/server` | Raw Node HTTP server, room access, WebSocket replication, MCP endpoint, persistence, and session cleanup. |
| `packages/shared` | Public TypeScript contracts, source/layout policy, and immutable starter templates. It contains no browser or server behavior. |

## Local workspace and protected-room access

The root route is local-first: it opens a Yjs document persisted in this browser's IndexedDB and uses local-only awareness. It never requests `/api/rooms`, opens `/ws`, creates a cookie, or exposes MCP/history/presence. The UI reports “Saved on this device” while this mode is active.

Every *online* room is protected. Choosing **Go online and share** or confirming **Create private room** in **Work with an agent** serializes the bounded portable workspace bundle and sends it to `POST /api/rooms`. The server admits the bundle in a detached candidate, then atomically persists the initial document and salted room-key verifier, sets the creator's HttpOnly cookie, and returns credentials. A failure leaves the local workspace intact. If the local document changes during the request, it remains the authoritative editable draft and the unconnected room is not adopted. On an unchanged success the browser records only the session id before navigation; the IndexedDB document is retained as an archived recovery copy, never cleared or reopened as a fork. The returned fragment is the shareable capability for another browser, where the normal fragment-to-cookie exchange occurs. Only successful agent promotion appends `&setup=agent` to the `#roomKey` fragment. RoomGate clears the fragment before mounting the workspace and opens setup once only after successful key exchange. Ordinary Share links and cookie-only access carry no setup intent. **Copy prompt** builds the bearer in memory on click. An MCP client supplies the separate bearer form on every request. Key rotation advances the access version and terminates live room sockets.

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Node server
  participant A as RoomAccessService
  participant D as LevelDB

  B->>S: POST /api/rooms { bounded local bundle }
  S->>S: Detached bundle admission
  S->>A: Rate-limit and create room grant
  S->>D: Atomically persist initial document and verifier
  S-->>B: session_id and raw room_key

  B->>S: POST /api/rooms/:id/access with room key
  S->>A: Verify room key
  A->>D: Read room-access record
  S-->>B: Signed HttpOnly room cookie

  B->>S: WebSocket, history, or rotation request
  S->>A: Validate cookie and access version

  B->>S: POST /api/rooms/:id/rotate
  S->>A: Replace verifier and advance version
  A->>D: Persist replacement record
  S->>S: Close current room sockets
  S-->>B: Replacement key and refreshed cookie
```

The server accepts explicit browser origins only in production, requires
`ROOM_COOKIE_SECRET`, and uses `CLIENT_ADDRESS_PROFILE=fly` only when the
single Fly client-IP header is the intended trusted source. It does not use
`X-Forwarded-For` as a general trust signal.

## Shared state, writes, and persistence

The root Yjs keys are `diagrams`, `diagramOrder`, `activity`, `presence`, and
`overlays`. The same schema is used by the local document and an online room;
only the transport and persistence owner change during promotion.
Each diagram contains a name, Mermaid `Y.Text`, and `nodePositions` `Y.Map`.
The server repairs the durable catalog and serializes persistence; browser
selection, camera, toolbar, flyout, drafts, and active drag presentation stay
local.

```mermaid
flowchart TB
  Local["Browser: local Yjs + IndexedDB\nCodeMirror and canvas"] -->|"explicit bounded snapshot"| Manager["SessionManager"]
  Browser["Online browser: CodeMirror and canvas\nlocal interaction state"] -->|"Yjs updates"| Socket["WebSocket transport"]
  Agent["MCP tool call"] -->|"fresh expected revision"| Manager["SessionManager"]
  Socket --> Manager

  Manager --> Doc["Canonical Yjs document\ndiagrams, source, layouts, overlays, activity, presence"]
  Manager -->|"serialized snapshot"| Snapshot["LevelDB session record"]
  Manager -->|"baseline and retained checkpoints"| History["LevelDB immutable history"]
  Doc -->|"accepted updates"| Socket
  Socket --> Browser
  Manager -->|"stale result: reread and merge"| Agent
```

MCP is an application writer, not an MCP transport-session owner. `getSession`
returns a session revision for creation. `readDiagram` returns a diagram
revision for replacement, rename, deletion, and restore. A stale revision is a
conflict signal: callers reread and deliberately merge before a retry. The
registered tools are `getSession`, `createDiagram`, `readDiagram`,
`listDiagramHistory`, `readDiagramRevision`, `writeDiagram`, `renameDiagram`,
`deleteDiagram`, and `restoreDiagramRevision`; a `diagrammingWorkflow` prompt
documents that sequence.

## Rendering and editing boundary

Mermaid source is the only durable diagram definition. React Flow is a
controlled presentation for flowcharts; its node positions are durable only
where the accepted source/layout policy permits them. Sequence controls append
source-backed participants and messages. Other valid Mermaid remains editable
in the source editor and navigable as SVG without structural mutation controls.

```mermaid
flowchart LR
  Source["Y.Text Mermaid source"] --> Render["Mermaid parse and render"]
  Render -->|"flowchart"| Flow["React Flow controlled canvas\nstructural controls"]
  Render -->|"sequence"| Sequence["SVG canvas\nparticipant and message controls"]
  Render -->|"other valid Mermaid"| Generic["SVG canvas\nsource-only"]
  Render -->|"invalid"| Fallback["Last valid SVG and parse error"]

  Flow -->|"minimal source diff"| Source
  Sequence -->|"source-backed change"| Source
  Flow <--> Positions["Yjs nodePositions"]
```

The web app keeps preview state per stable diagram ID so a last-valid SVG and
parse error do not leak across tabs. Versioned overlay scenes are durable but
independent from Mermaid source/layout; selection, tool drafts, camera, and
handles remain local. A focused adapter projects world geometry and semantic
anchor fallbacks into either renderer family.

## Interfaces and deployment

| Interface | Authentication and role |
| --- | --- |
| `POST /api/rooms` | Explicitly creates a protected online room; an optional bounded local workspace bundle is admitted and persisted atomically as its initial document. |
| `POST`/`GET /api/rooms/:sessionId/access` | Exchanges a room key for, or validates, a browser room cookie. |
| `POST /api/rooms/:sessionId/rotate` | Cookie-authorized key rotation and immediate socket revocation. |
| `GET`/`POST /api/sessions/:sessionId/diagrams/...` | Cookie-authorized current diagram and revision-history access. |
| `POST /mcp` | Modern MCP, authorized by the room-scoped bearer; no session-directory discovery. |
| `/ws/:sessionId` | Cookie-authorized Yjs sync and filtered awareness replication. |
| `/health` | Readiness response. |

The repository supplies a Vercel build configuration for `apps/web`, a Fly
configuration plus Docker image for the server, and a CI server deployment on
successful pushes to `main`. Those files describe intended infrastructure; a
deployment's current external health still requires a live check.

## Verification map

The root package scripts define the standard build, lint, typecheck, and unit
test gates. Browser validation is intentionally split between owned-service
tests that build and run an isolated production-like stack and focused/manual
gates that expect explicitly supplied services. See
[docs/context-map.md#verification-and-evidence](docs/context-map.md#verification-and-evidence)
for the exact commands and CI coverage.

For ownership details, invariants, retention, and scaling limits, continue to
[docs/context-map.md](docs/context-map.md). Update that map when a durable
schema, public contract, or cross-package boundary changes.
