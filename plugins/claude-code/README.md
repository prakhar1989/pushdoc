# Pushdoc Plugin for Claude Code

Publish and share interactive **HTML** prototypes and **Markdown** documents (with Shiki syntax highlighting and theme-aware Mermaid diagrams) directly from Claude Code to [pushdoc.dev](https://pushdoc.dev).

## What's Included
- **Remote MCP Server (`https://pushdoc.dev/mcp`):** Exposes `push_doc`, `update_doc`, `list_docs`, `get_doc`, and `delete_doc` with OAuth 2.1 browser sign-in.
- **Pushdoc Skill (`skills/pushdoc/SKILL.md`):** Guides Claude on publishing Markdown/HTML, Mermaid diagrams, visibility (`public` vs `private`), and in-place updates.
- **Rich Diagrams Skill (`skills/pushdoc-diagrams/SKILL.md`):** Guides Claude through Pele's full 32-type Mermaid diagram catalog (`architecture-beta`, `agentflow-beta`, `swimlane-beta`, C4, Wardley maps, Sankey, radar, quadrant, Ishikawa, and more) with verified syntax references.

## Local Testing
```bash
claude --plugin-dir ./plugins/claude-code
```

## Installing from a Marketplace
```bash
/plugin marketplace add /path/to/artifacts   # or a public GitHub repo
/plugin install pushdoc@pushdoc
```
