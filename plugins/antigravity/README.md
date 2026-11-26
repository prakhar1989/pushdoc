# Pushdoc Plugin for Antigravity

Publish and share interactive **HTML** prototypes and **Markdown** documents (with Shiki syntax highlighting and theme-aware Mermaid diagrams) directly from Antigravity to [pushdoc.dev](https://pushdoc.dev).

## What's Included
- **Remote MCP Server (`https://pushdoc.dev/mcp`):** Exposes `push_doc`, `update_doc`, `list_docs`, `get_doc`, and `delete_doc` with OAuth 2.1 browser sign-in.
- **Pushdoc Skill (`skills/pushdoc/SKILL.md`):** Guides the agent on publishing Markdown/HTML, Mermaid diagrams, visibility (`public` vs `private`), and in-place updates.

## Setup
1. Install and enable the plugin in Antigravity (**Customizations**).
2. On first tool use (or from the plugin's account settings), complete the OAuth sign-in flow in your browser at `pushdoc.dev`.
3. Ask the agent to publish any Markdown doc or HTML prototype to Pushdoc.
