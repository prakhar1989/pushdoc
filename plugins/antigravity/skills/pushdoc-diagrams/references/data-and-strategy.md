# Pele Reference: Data, Metrics & Strategy Diagrams

All examples below are verified against Pele 1.13 (Mermaid 12.1.0 syntax).

## 1. XY Charts (`xychart-beta` / `xychart`)

Best for benchmarks, latency trends, throughput, and bar + line target comparisons.

- Use frontmatter `themeVariables.xyChart.plotColorPalette` with `var(--pele-*)` CSS variables to stay light/dark theme-aware.

```mermaid
---
config:
  themeVariables:
    xyChart:
      plotColorPalette: "var(--pele-accent), var(--pele-series-2)"
---
xychart-beta
  title "P95 API Latency (ms) vs Target"
  x-axis [Jan, Feb, Mar, Apr, May, Jun]
  y-axis "Milliseconds" 0 --> 200
  bar [145, 132, 118, 92, 74, 61]
  line [100, 100, 100, 100, 100, 100]
```

## 2. Sankey (`sankey-beta` / `sankey`)

Best for traffic routing, conversion funnels, token/cost allocation, and resource flows.

- CSV rows of `Source,Target,Value` (Pele also supports Unicode names and quoted CSV fields).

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

## 3. Quadrant Chart (`quadrantChart`)

Best for roadmap prioritization, effort-vs-impact matrices, and risk-vs-likelihood grids.

- Point coordinates `[x, y]` must be in `[0, 1]` (left-to-right, bottom-to-top).

```mermaid
quadrantChart
  title RFC Initiative Prioritization
  x-axis Low Effort --> High Effort
  y-axis Low Impact --> High Impact
  quadrant-1 Strategic Bets
  quadrant-2 Quick Wins
  quadrant-3 Defer
  quadrant-4 Time Sinks
  Diagram Skill: [0.22, 0.88]
  Team Workspaces: [0.78, 0.90]
  Custom Themes: [0.35, 0.55]
  PDF Export: [0.75, 0.35]
```

## 4. Radar Chart (`radar-beta`)

Best for multi-criteria architecture comparisons, vendor evaluations, and capability profiles.

- Declare `axis id["Label"], ...`, then `curve id["Label"]{v1, v2, ...}`, plus optional `min`, `max`, `ticks`, `graticule polygon` (or `circle`).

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

## 5. Treemap (`treemap-beta` / `treemap`)

Best for hierarchical budget breakdowns, bundle-size analysis, and storage quotas.

- Indented hierarchy with quoted labels; leaf nodes carry `: <number>`.

```mermaid
treemap-beta
  "Cloud Spend ($/mo)"
    "Compute"
      "Workers": 420
      "Queues": 110
    "Storage"
      "D1 Database": 280
      "R2 Buckets": 190
    "Observability"
      "Logs": 150
      "Traces": 95
```

## 6. Pie Chart (`pie`)

Best for quick part-to-whole proportions (keep to 3–6 slices; add `showData` for exact values).

```mermaid
pie showData
  title Artifact Types Published
  "Markdown RFCs" : 58
  "HTML Prototypes" : 29
  "Diagrams & Maps" : 13
```

## 7. Venn Diagram (`venn-beta`)

Best for product sweet spots, shared abstractions, and overlapping ownership.

- Declare `set A["Label"]`, then `union A,B["Overlap"]` and `union A,B,C["Center"]`.

```mermaid
venn-beta
  title Good Architecture Decisions
  set A["Fast to ship"]
  set B["Easy to operate"]
  set C["Scales cleanly"]
  union A,B["Pragmatic MVP"]
  union B,C["Boring & reliable"]
  union A,C["High-leverage bet"]
  union A,B,C["Sweet spot"]
```

## 8. Wardley Map (`wardley-beta`)

Best for platform strategy, build-vs-buy decisions, and mapping component maturity.

- Coordinates are `[visibility, evolution]` from `0.0` to `1.0` (`visibility`: top = user-facing; `evolution`: left = Genesis, right = Commodity).
- Use `anchor`, `component`, `A -> B` dependencies, `evolve Name <newEvolution>`, and `note "Quoted text" [vis, evo]` (**gotcha:** `note` text must be quoted!).

```mermaid
wardley-beta
  title SaaS Platform Strategy
  anchor Customer [0.95, 0.55]
  component Collaboration UI [0.80, 0.42]
  component Agent Skills [0.72, 0.22]
  component Diagram Renderer [0.60, 0.65]
  component Edge Compute [0.35, 0.85]
  component Object Storage [0.20, 0.92]
  Customer -> Collaboration UI
  Customer -> Agent Skills
  Collaboration UI -> Diagram Renderer
  Collaboration UI -> Edge Compute
  Agent Skills -> Edge Compute
  Edge Compute -> Object Storage
  evolve Agent Skills 0.58
  note "Differentiate here" [0.75, 0.12]
```

## 9. Cynefin (`cynefin-beta`)

Best for incident triage playbooks, operational decision frameworks, and categorizing uncertainty.

- Five domains: `complex`, `complicated`, `chaotic`, `clear`, `confusion`.
- **Syntax gotcha:** Quote item labels and transition labels (`complex --> complicated: "Pattern identified"`).

```mermaid
cynefin-beta
  title Engineering Incident Triage
  complex
    "Distributed race condition"
    "Emergent traffic spike"
  complicated
    "Slow SQL query plan"
    "Memory leak in worker"
  chaotic
    "Full region outage"
    "Credential leak"
  clear
    "Expired TLS cert"
    "Disk quota alert"
  confusion
    "Unclassified 5xx spike"
  complex --> complicated: "Pattern identified"
  complicated --> clear: "Runbook codified"
```

## 10. Ishikawa / Fishbone (`ishikawa-beta` / `ishikawa`)

Best for postmortems, incident reviews, and structured root-cause analysis.

- Indentation-based: root effect on line 2, major categories at indent 1, contributing causes at indent 2+.

```mermaid
ishikawa-beta
  P99 Latency Spike
    Database
      Missing composite index
      Lock contention
    Network
      Cross-region hop
      TLS handshake overhead
    Application
      N+1 query loop
      Unbounded JSON payload
    Infrastructure
      Cold worker isolate
```
