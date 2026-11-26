# Pushdoc Plugin for Claude Code

Publish and share interactive **HTML** prototypes and **Markdown** documents (with Shiki syntax highlighting and theme-aware Mermaid diagrams) directly from Claude Code to [pushdoc.dev](https://pushdoc.dev).

## What's Included
- **Remote MCP Server (`https://pushdoc.dev/mcp`):** Exposes `push_doc`, `update_doc`, `list_docs`, `get_doc`, and `delete_doc` with OAuth 2.1 browser sign-in.
- **Pushdoc Skill (`skills/pushdoc/SKILL.md`):** Guides Claude on publishing Markdown/HTML, Mermaid diagrams, visibility (`public` vs `private`), and in-place updates.

## Local Testing
```bash
claude --plugin-dir ./plugins/claude-code
```

## Installing from a Marketplace
```bash
/plugin marketplace add /path/to/artifacts   # or a public GitHub repo
/plugin install pushdoc@pushdoc
```
