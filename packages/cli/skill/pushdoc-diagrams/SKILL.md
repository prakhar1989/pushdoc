---
name: pushdoc-diagrams
description: Choose and author expressive Mermaid diagrams for Pushdoc Markdown documents using Pele's full 32-type catalog (architecture, agentflow, swimlane, C4, Wardley maps, event modeling, Sankey, quadrant, radar, treemap, Ishikawa, Venn, Cynefin, timeline, kanban, packet, tree view, and more) instead of defaulting to generic box flowcharts and sequence diagrams.
---

# Pushdoc Rich Diagrams (Pele)

Pushdoc renders every ```` ```mermaid ```` block synchronously to theme-aware SVG via **[Pele](https://pele.run)** (Mermaid 12.1.0 syntax, responsive layout, light/dark CSS variables, and a built-in full-screen expand lightbox).

**Core rule:** Do **not** default to plain `flowchart` rectangles or `sequenceDiagram` arrows when a purpose-built diagram type communicates the structure more clearly. Pick the diagram that matches the shape of the idea.

## Upgrade Guide — Instead of Generic Boxes or Sequences

| If you were about to draw… | Reach for instead | Why it's clearer |
|---|---|---|
| Cloud / infra topology in a `flowchart` | `architecture-beta` | Built-in `cloud`, `server`, `database`, `disk`, `internet` icons + directional ports (`R --> L`) and grouped zones |
| Multi-agent / LLM tool loop in a `flowchart` | `agentflow-beta` | Dedicated `flow` lanes, external `connector`s, semantic `input`/`task`/`tool`/`refdoc`/`decision`/`action` shapes, `-.-` tool links |
| Cross-team or cross-service handoffs in a `sequenceDiagram` | `swimlane-beta` | Explicit horizontal/vertical ownership lanes with decision branches and handoffs |
| System context / container / deployment boundaries | `C4Context`, `C4Container`, `C4Component`, `C4Deployment` | Standardized C4 hierarchy, tech labels, databases, and external boundaries |
| Domain events, commands, and read models | `eventmodeling` | Automatic UI/Automation, Command/Read Model, and Event Stream swimlanes |
| Traffic, funnel, or budget splits in a table or flowchart | `sankey-beta` | Proportional flow widths make bottlenecks and drop-offs immediately obvious |
| Priority / risk / effort-vs-impact trade-offs | `quadrantChart` | Instant 2×2 visual positioning |
| Multi-criteria architecture comparison | `radar-beta` | Compares 2–4 options across 4–6 dimensions on one spider plot |
| Postmortem root-cause breakdown | `ishikawa-beta` | Classic fishbone grouping causes by category (Database, Network, App, Infra) |
| Build-vs-buy / platform maturity strategy | `wardley-beta` | Plots Value Chain visibility against Genesis → Commodity evolution + `evolve` arrows |
| Hierarchical cost, disk, or LOC breakdown | `treemap-beta` | Area-proportional nested rectangles |
| Repo / directory layout in ASCII art | `treeView-beta` | Crisp SVG folder/file tree with icons and inline `## descriptions` |
| Binary header / token / wire format in a Markdown table | `packet-beta` | Exact bit-range layout diagrams |
| Roadmap / milestones in bullet points | `timeline` or `gantt` | Visual chronology (`timeline`) or dependency-linked schedule (`gantt`) |

## Diagram Chooser (All 32 Pele Types)

### Architecture & Systems → read `references/architecture-and-systems.md`
- **Cloud & infra topology:** `architecture-beta`
- **C4 architecture views:** `C4Context`, `C4Container`, `C4Component`, `C4Dynamic`, `C4Deployment`
- **AI / agent pipelines:** `agentflow-beta`
- **Cross-team / cross-service processes:** `swimlane-beta`
- **Event-sourced / CQRS flows:** `eventmodeling`
- **Layered stacks & grid blocks:** `block-beta`
- **Binary protocols & packet headers:** `packet-beta`
- **Directory & file hierarchies:** `treeView-beta`
- **Actor capabilities & boundaries:** `usecase-beta`
- **Requirements traceability:** `requirementDiagram`
- **DSL / parser grammars:** `railroad-ebnf-beta`, `railroad-beta`, `railroad-abnf-beta`, `railroad-peg-beta`

### Data, Metrics & Strategy → read `references/data-and-strategy.md`
- **Time series & bar+line metrics:** `xychart-beta`
- **Proportional flows & funnels:** `sankey-beta`
- **2×2 prioritization matrices:** `quadrantChart`
- **Multi-axis trade-off comparisons:** `radar-beta`
- **Hierarchical size / budget breakdowns:** `treemap-beta`
- **Simple part-to-whole shares:** `pie`
- **Concept / capability overlaps:** `venn-beta`
- **Value-chain evolution maps:** `wardley-beta`
- **Complexity & incident triage domains:** `cynefin-beta`
- **Postmortem fishbone root-cause analysis:** `ishikawa-beta`

### Planning, Workflows & Classics → read `references/planning-and-workflows.md`
- **Milestones & history:** `timeline`
- **Dependency schedules:** `gantt`
- **Sprint / workstream boards:** `kanban`
- **User / developer experience scores:** `journey`
- **Topic & taxonomy brainstorming:** `mindmap`
- **Branching & release flows:** `gitGraph`
- **Lifecycles & state machines:** `stateDiagram-v2`
- **Relational schemas:** `erDiagram`
- **Types & OOP interfaces:** `classDiagram`
- **Algorithm / general DAGs:** `flowchart` (use semantic `@{ shape: ... }` shapes!)
- **Strict request/response protocols:** `sequenceDiagram` (use `autonumber`, `box`, `alt`/`par`)

## High-Impact Starter Recipes

### 1. Cloud & Service Architecture (`architecture-beta`)
Built-in icons: `cloud`, `server`, `database`, `disk`, `internet`. Connect explicit sides (`L`, `R`, `T`, `B`).

```mermaid
architecture-beta
  group edge(cloud)[Cloudflare Edge]
    service worker(server)[Worker API] in edge
    service d1(database)[D1 SQLite] in edge
    service r2(disk)[R2 Storage] in edge
  service client(internet)[Browser / CLI]
  client:R --> L:worker
  worker:B --> T:d1
  worker:R --> L:r2
```

### 2. AI & Multi-Agent Workflows (`agentflow-beta`)
Use `flow` for agent scopes, `connector` for external APIs, `-.-` for tool/doc/connector references, and `-->` for execution flow.

```mermaid
agentflow-beta TB
  brief["Release brief"]@{ shape: input }
  flow drafter["Drafting Agent"]
    draft["Draft notes"]@{ shape: task }
    search["changelog_search"]@{ shape: tool }
    guide["Style guide"]@{ shape: refdoc }
    draft -.- search
    draft -.- guide
  end
  flow reviewer["Review Agent"]
    check["Verify claims"]@{ shape: task }
    ok["Accurate?"]@{ shape: decision }
    check --> ok
  end
  connector github["GitHub API"]
  publish["Publish release"]@{ shape: action }
  brief --> draft
  draft --> check
  ok -->|yes| publish
  ok -->|no| draft
  publish -.- github
```

### 3. Cross-Team Handoffs (`swimlane-beta`)

```mermaid
swimlane-beta LR
  subgraph Customer
    req["Submit request"] --> done["Receive fix"]
  end
  subgraph Support
    triage["Triage ticket"] --> known{"Known issue?"}
    known -->|Yes| reply["Send workaround"]
  end
  subgraph Engineering
    investigate["Investigate root cause"] --> patch["Ship hotfix"]
  end
  req --> triage
  known -->|No| investigate
  reply --> done
  patch --> done
```

### 4. Proportional Flows (`sankey-beta`)

```mermaid
sankey-beta
  API Traffic,Cache Hit,68
  API Traffic,Origin Read,24
  API Traffic,Write Path,8
  Origin Read,D1 Query,18
  Origin Read,R2 Fetch,6
  Write Path,D1 Write,5
  Write Path,R2 Put,3
```

### 5. Strategy & Trade-Offs (`radar-beta` / `quadrantChart` / `wardley-beta`)

```mermaid
radar-beta
  title Backend Architecture Trade-offs
  axis perf["Latency"], cost["Cost Efficiency"], dx["Dev Experience"], scale["Auto-Scaling"], ops["Zero Ops"]
  curve cf["Cloudflare Workers"]{5, 5, 4, 5, 5}
  curve k8s["Self-Managed K8s"]{4, 3, 2, 5, 1}
  curve vps["Single VPS"]{4, 5, 4, 2, 3}
  max 5
  min 0
```

## Visual Craft & Pele Best Practices

1. **Pair complementary diagrams instead of cramming one giant graph:** Aim for 5–12 elements per diagram. An RFC shines with an `architecture-beta` (or `C4Container`) system overview + a `swimlane-beta` (or `eventmodeling`) workflow + a `quadrantChart` or `radar-beta` for trade-offs.
2. **Let Pushdoc's theme variables style your diagram:** Pushdoc sets light and dark `--pele-*` CSS variables automatically. Avoid hardcoded hex colors (`style A fill:#...`) that break dark mode. When you need custom chart palettes in frontmatter `themeVariables`, prefer `var(--pele-accent)`, `var(--pele-critical)`, or `var(--pele-series-1)` through `var(--pele-series-8)`.
3. **Keep labels crisp and safe:**
   - 2–5 words per node; move long explanations to surrounding Markdown prose.
   - Always quote labels containing parentheses, colons, slashes, or punctuation: `api["Worker API (Hono)"]`.
   - Avoid raw HTML tags (`<br/>`, `<b>`, `<i>`); Pele uses SVG text and strips arbitrary HTML.
4. **Know when to switch to an HTML artifact:** Use Pele for clear static diagrams inside Markdown docs. Switch to a `type: "html"` artifact only when the reader needs interactive filters, hover tooltips, sliders, or live calculators.
5. **Load the reference files before writing unfamiliar syntax:** Read `references/architecture-and-systems.md`, `references/data-and-strategy.md`, or `references/planning-and-workflows.md` for verified Pele 1.13 syntax and gotchas.
