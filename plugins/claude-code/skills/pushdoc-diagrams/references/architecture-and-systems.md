# Pele Reference: Architecture & Systems Diagrams

All examples below are verified against Pele 1.13 (Mermaid 12.1.0 syntax).

## 1. Architecture (`architecture-beta`)

Best for cloud infrastructure, service topologies, and network boundaries.

- **Built-in icons:** `cloud`, `server`, `database`, `disk`, `internet`.
- **Syntax:** `group id(icon)[Label]`, `service id(icon)[Label] in groupId`, `junction id in groupId`.
- **Directional ports:** Specify exact attachment sides (`L`, `R`, `T`, `B`) on each edge, e.g. `client:R --> L:api` or undirected `a:R -- L:b`.

```mermaid
architecture-beta
  group edge(cloud)[Cloudflare Edge]
    service worker(server)[Worker API] in edge
    service d1(database)[D1 SQLite] in edge
    service r2(disk)[R2 Buckets] in edge
  group sandbox(cloud)[Sandbox Origin]
    service view(server)[view.pushdoc.dev] in sandbox
  service client(internet)[Browser / CLI]
  client:R --> L:worker
  worker:B --> T:d1
  worker:R --> L:r2
  client:B --> T:view
```

## 2. C4 Diagrams (`C4Context`, `C4Container`, `C4Component`, `C4Dynamic`, `C4Deployment`)

Best for formal architecture RFCs with explicit people, containers, technologies, and trust boundaries.

```mermaid
C4Container
  title Container diagram for Pushdoc
  Person(dev, "Developer / Agent", "Publishes docs via Web, CLI, or MCP")
  System_Boundary(pd, "Pushdoc Platform") {
    Container(web, "Solid 2 SPA", "TypeScript", "Reader, editor, and library UI")
    Container(api, "Worker API", "Hono on Cloudflare Workers", "REST API, MCP server, Better Auth")
    ContainerDb(d1, "Metadata DB", "Cloudflare D1", "Users, teams, folders, revisions, comments")
    ContainerDb(r2, "Artifact Store", "Cloudflare R2", "Immutable versioned Markdown & HTML blobs")
  }
  Rel(dev, web, "Reads & comments", "HTTPS")
  Rel(dev, api, "Pushes docs", "CLI / MCP")
  Rel(api, d1, "Queries metadata")
  Rel(api, r2, "Stores versioned content")
```

For deployment topologies, use `C4Deployment` with `Deployment_Node(...)`:

```mermaid
C4Deployment
  title Pushdoc Production Deployment
  Deployment_Node(cf, "Cloudflare Global Network", "Edge PoPs") {
    Container(worker, "Pushdoc Worker", "Hono + Solid 2", "Serves SPA, API, MCP")
    ContainerDb(d1, "D1 Database", "SQLite", "Metadata & FTS5 index")
    ContainerDb(r2, "R2 Bucket", "Object Storage", "Immutable artifact revisions")
  }
  Deployment_Node(sandbox, "view.pushdoc.dev", "Cookie-less Origin") {
    Container(iframe, "HTML Sandbox", "Worker Route", "Isolated HTML rendering")
  }
  Rel(worker, d1, "Reads/writes")
  Rel(worker, r2, "Stores blobs")
  Rel(worker, iframe, "Signs raw URLs")
```

## 3. Agentflow (`agentflow-beta`)

Best for AI agent orchestration, tool calling, RAG references, and human-in-the-loop approvals.

- **Direction:** `agentflow-beta TB` or `agentflow-beta LR`.
- **Scopes:** `flow id["Label"] ... end`, `global ... end`, `connector id["Label"]`.
- **Semantic shapes (`@{ shape: ... }`):** `input`, `task` (default), `tool`, `refdoc`, `decision`, `action`.
- **Edges (important gotcha!):**
  - `-->` for execution sequence (supports labels like `-->|yes|`).
  - `-.-` (undirected dotted line, **not** `-.->`) for tool, `refdoc`, and `connector` attachments!
  - `--x` for failure / rejection paths.

```mermaid
agentflow-beta TB
  brief["User Prompt"]@{ shape: input }
  flow researcher["Research Agent"]
    plan["Plan queries"]@{ shape: task }
    search["code_search"]@{ shape: tool }
    docs["Architecture Spec"]@{ shape: refdoc }
    plan -.- search
    plan -.- docs
  end
  flow writer["Author Agent"]
    draft["Draft RFC"]@{ shape: task }
    ok["Passes checks?"]@{ shape: decision }
    draft --> ok
  end
  connector pushdoc["Pushdoc MCP"]
  publish["Publish doc"]@{ shape: action }
  brief --> plan
  plan --> draft
  ok -->|yes| publish
  ok --x|no| plan
  publish -.- pushdoc
```

## 4. Swimlane (`swimlane-beta`)

Best for cross-team handoffs, incident response workflows, and multi-service processes.

- Use `swimlane-beta LR` (horizontal lanes) or `swimlane-beta TB` (vertical columns).
- Each top-level `subgraph Name ... end` becomes a lane.

```mermaid
swimlane-beta LR
  subgraph Applicant
    submit["Submit application"] --> sign["Sign agreement"]
  end
  subgraph Reviewer
    screen["Screen application"] --> ok{"Approved?"}
  end
  subgraph System
    create["Create account"] --> welcome["Send welcome email"]
  end
  submit --> screen
  ok -->|Needs changes| submit
  ok -->|Approved| sign
  sign --> create
```

## 5. Event Modeling (`eventmodeling`)

Best for CQRS, event-driven architecture, and end-to-end state-change timelines.

- **Frame syntax:** `tf <num> <kind> <Name>` (use `rf` to reset arrow chaining for a new slice).
- **Kinds:** `ui` (screen), `pcr` (processor/automation), `cmd` (command), `rmo` (read model), `evt` (domain event).
- **Namespaced streams:** Prefix an event with `StreamName.EventName` (e.g. `Orders.OrderPlaced`) to create a dedicated `Stream: Orders` lane.
- **Optional payload:** Append `{ field: type }` inline after the name.

```mermaid
eventmodeling
  tf 01 ui CheckoutUI
  tf 02 cmd PlaceOrder { orderId: string, total: number }
  tf 03 evt Orders.OrderPlaced { orderId: string, total: number }
  tf 04 rmo OrderSummary
  tf 05 pcr PaymentWorker
  tf 06 cmd ChargeCard
  tf 07 evt Payments.CardCharged
```

## 6. Block Diagrams (`block-beta`)

Best for layered hardware/software stacks, memory layouts, and aligned grid architectures.

- Declare `columns N`; use `space` for empty grid cells and `:2` to span multiple columns.

```mermaid
block-beta
  columns 3
  a["Client / CLI"] b["Hono Worker API"] c["Better Auth"]
  space d["D1 SQLite"]:2
  space e["R2 Versioned Blobs"]:2
  a --> b
  b --> c
  b --> d
  b --> e
```

## 7. Packet Diagrams (`packet-beta`)

Best for wire formats, binary frames, token structures, and protocol headers.

```mermaid
packet-beta
  title API Token Frame
  0-7: "Version (1B)"
  8-15: "Scope Flags"
  16-31: "Team Hash (2B)"
  32-63: "Random Entropy (Part 1)"
  64-95: "Random Entropy (Part 2)"
```

## 8. Tree View (`treeView-beta`)

Best for repository layouts, package trees, and API route hierarchies.

- Enable built-in folder/file icons via frontmatter `config.treeView.showIcons: true`.
- Add inline annotations with `## description`.

```mermaid
---
config:
  treeView:
    showIcons: true
---
treeView-beta
  pushdoc
    packages
      web ## Cloudflare Worker + Solid 2 SPA
        src
          api ## Hono routes, Better Auth, MCP
          app ## UI components & Pele renderer
      cli ## Standalone Node CLI + agent skills
      shared ## Zod schemas & shared types
```

## 9. Use Case (`usecase-beta`)

Best for capability scoping and actor-to-feature boundaries.

- **Syntax gotcha:** Declare use cases as `Id(Label)` inside `systemBoundary Name ... end`.
- **Include / extend arrows (gotcha!):** Put `: include` or `: extend` *between* `..>` and the target: `Publish ..> : include Version`.

```mermaid
usecase-beta
  actor Agent
  actor Reviewer
  systemBoundary Pushdoc
    Publish(Publish doc)
    Version(Create revision)
    Notify(Notify team)
    Comment(Review & comment)
  end
  Agent --> Publish
  Reviewer --> Comment
  Publish ..> : include Version
  Notify ..> : extend Publish
```

## 10. Requirements (`requirementDiagram`)

Best for compliance, SLA traceability, and verification mapping.

- **Syntax gotcha:** Keep `id` numeric or simple (avoid unquoted hyphens like `REQ-1`).

```mermaid
requirementDiagram
  requirement perf_req {
    id: 1
    text: Diagrams render synchronously without external CDN
    risk: low
    verifymethod: test
  }
  element pele_engine {
    type: library
  }
  pele_engine - satisfies -> perf_req
```

## 11. Railroad / Grammar (`railroad-ebnf-beta`, `railroad-beta`, `railroad-abnf-beta`, `railroad-peg-beta`)

Best for query languages, URL/path syntax, DSLs, and CLI grammar documentation.

```mermaid
railroad-ebnf-beta
  title Folder Path Grammar
  folder_path = slug , [ "/" , slug ] ;
  slug = alnum , { alnum | "-" } ;
```
