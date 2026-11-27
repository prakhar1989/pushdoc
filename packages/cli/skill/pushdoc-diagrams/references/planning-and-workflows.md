# Pele Reference: Planning, Workflows & Upgraded Classics

All examples below are verified against Pele 1.13 (Mermaid 12.1.0 syntax).

## 1. Timeline (`timeline`)

Best for roadmaps, release histories, and phased milestones grouped by `section`.

```mermaid
timeline
  title Pushdoc Evolution
  section Foundation
    Q1 : Markdown + HTML hosting : Shiki & Pele SVG
  section Agent Workflows
    Q2 : MCP server + OAuth 2.1 : CLI & Agent Skills
  section Collaboration
    Q3 : Team workspaces : Revision history & review comments
```

## 2. Gantt (`gantt`)

Best for migration schedules, critical-path plans, and dependency-linked tasks.

- Status tags: `done`, `active`, `crit`, `milestone`. Chain tasks cleanly with `after <taskId>`.

```mermaid
gantt
  title Migration Rollout
  dateFormat YYYY-MM-DD
  section Prep
    Schema migration :done, m1, 2026-01-01, 5d
    Dual-write worker :active, m2, after m1, 7d
  section Cutover
    Shadow reads :m3, after m2, 5d
    100% cutover :crit, m4, after m3, 3d
```

## 3. Kanban (`kanban`)

Best for sprint snapshots, launch checklists, and workstream status boards.

- Optional card metadata: `@{ assigned: "Alice", ticket: "PD-42", priority: "Very High" | "High" | "Low" | "Very Low" }`.

```mermaid
kanban
  backlog[Backlog]
    t1[Add Wardley examples]@{ priority: "Low" }
  inProgress[In Progress]
    t2[Ship pushdoc-diagrams skill]@{ assigned: "Alice", ticket: "PD-42", priority: "Very High" }
  review[In Review]
    t3[Verify Pele 1.13 renders]@{ assigned: "Bob", priority: "High" }
  done[Done]
    t4[Audit MCP skills]
```

## 4. User Journey (`journey`)

Best for UX audits, developer onboarding flows, and friction-point analysis (scores `1` to `5`).

```mermaid
journey
  title First-Time Agent Publishing Journey
  section Setup
    Install CLI: 5: Developer, Agent
    Approve device login: 4: Developer
  section Publish
    Generate RFC with diagrams: 5: Agent
    Review & comment in browser: 5: Developer
    Resolve feedback in v2: 5: Agent
```

## 5. Mindmap (`mindmap`)

Best for concept exploration, taxonomy mapping, and brainstorming trees.

```mermaid
mindmap
  root((Pele Diagrams))
    Architecture
      architecture-beta
      C4Container
      agentflow-beta
    Strategy
      wardley-beta
      cynefin-beta
      quadrantChart
    Analysis
      sankey-beta
      treemap-beta
      ishikawa-beta
      radar-beta
```

## 6. Git Graph (`gitGraph`)

Best for branching strategies, release trains, cherry-picks, and hotfix workflows.

```mermaid
gitGraph
  commit id: "v1.0"
  branch feat/diagrams
  commit id: "add skill"
  commit id: "verify pele"
  checkout main
  commit id: "hotfix"
  merge feat/diagrams id: "v1.1" tag: "release"
```

## 7. State Diagram (`stateDiagram-v2`)

Best for lifecycles, approval workflows, and nested composite states.

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> InReview : publish
  state InReview {
    [*] --> OpenComments
    OpenComments --> Revised : push v(N+1)
    Revised --> OpenComments : more feedback
    Revised --> [*] : resolve all
  }
  InReview --> Published : approve
  Published --> [*]
```

## 8. Entity Relationship (`erDiagram`)

Best for database schemas, cardinality, and key constraints (`PK`, `FK`, `UK`).

```mermaid
erDiagram
  TEAM ||--o{ ARTIFACT : owns
  ARTIFACT ||--|{ REVISION : has
  ARTIFACT ||--o{ COMMENT : receives
  ARTIFACT {
    string id PK
    string title
    string type
    string visibility
  }
```

## 9. Class Diagram (`classDiagram`)

Best for TypeScript interfaces, domain models, and polymorphism.

```mermaid
classDiagram
  class SkillProvider {
    <<interface>>
    +listSkills() SkillEntry[]
    +readResource(uri) TextResource
  }
  class BuiltinSkills
  class UserFolderSkills
  SkillProvider <|.. BuiltinSkills
  SkillProvider <|.. UserFolderSkills
```

## 10. Upgraded Flowchart (`flowchart`)

When a general flowchart *is* the right fit, avoid a sea of identical boxes — use Mermaid v11/v12 semantic `@{ shape: ... }` shapes (`stadium`, `hex`, `cyl`, `das`, `procs`, `docs`, `lin-cyl`, `lean-r`, `flag`) and clean `LR` / `TD` flow:

```mermaid
flowchart LR
  user@{ shape: stadium, label: "Browser / CLI" }
  edge@{ shape: hex, label: "Auth & Rate Limit" }
  api["Worker API"]
  cache@{ shape: cyl, label: "Edge Cache" }
  queue@{ shape: das, label: "Job Queue" }
  workers@{ shape: procs, label: "Async Workers" }
  docs@{ shape: docs, label: "Versioned Blobs" }
  user --> edge --> api
  api --> cache
  api --> queue --> workers --> docs
```

## 11. Upgraded Sequence Diagram (`sequenceDiagram`)

Reserve sequence diagrams for exact protocol handshakes and ordered RPC traces. Use `autonumber`, `actor`, `box` groupings, and `alt` / `opt` / `par` blocks for clarity:

```mermaid
sequenceDiagram
  autonumber
  actor User
  box Pushdoc Edge
    participant API as Worker API
    participant R2 as R2 Blobs
  end
  User->>API: PUT /api/artifacts/:id (expectedVersion: 2)
  alt Version matches
    API->>R2: Store v3.md
    API-->>User: 200 OK (v3)
  else Stale version
    API-->>User: 409 VERSION_CONFLICT
  end
```
