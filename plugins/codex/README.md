# Pushdoc Plugin for Codex & ChatGPT

Publish and share interactive **HTML** prototypes and **Markdown** documents (with Shiki syntax highlighting and theme-aware Mermaid diagrams) directly from Codex and ChatGPT to [pushdoc.dev](https://pushdoc.dev).

Packaged using the portable [Agent Plugins 1.0](https://agent-plugins.org/specification) format (`plugin.json` + `mcp.json`) with OpenAI presentation metadata under `extensions["com.openai"]`, per the [OpenAI Plugin Packaging Guide](https://developers.openai.com/plugins/build/plugins).

## What's Included
- **Remote MCP Server (`https://pushdoc.dev/mcp`):** Streamable HTTP MCP server with OAuth 2.1 Dynamic Client Registration (DCR), exposing `push_doc`, `patch_doc`, `update_doc`, `list_docs`, `get_doc`, `delete_doc`, `list_teams`, `list_folders`, `create_folder`, `rename_folder`, `delete_folder`, `list_revisions`, `restore_revision`, `list_comments`, `add_comment`, and `resolve_comment`.
- **Pushdoc Skill (`skills/pushdoc/SKILL.md`):** Guides Codex on publishing Markdown/HTML, workspaces (`Personal` & `Team`), visibility (`private`, `team`, `public`), in-place patching, revision history, and review comments.
- **Rich Diagrams Skill (`skills/pushdoc-diagrams/SKILL.md`):** Guides Codex through Pele's full 32-type Mermaid diagram catalog (`architecture-beta`, `agentflow-beta`, `swimlane-beta`, C4, Wardley maps, Sankey, radar, quadrant, Ishikawa, and more) with verified syntax references.

## Install from the Repo Marketplace

### Via Codex CLI
Add this repository as a Codex plugin marketplace:

```bash
codex plugin marketplace add prakhar1989/pushdoc
```

Or from a local checkout:

```bash
codex plugin marketplace add /path/to/pushdoc
```

### Via ChatGPT / Codex Desktop App
1. Open the repo in Codex (which automatically discovers `.agents/plugins/marketplace.json`), or add the marketplace via the CLI command above.
2. Restart the ChatGPT desktop app, open the **Plugins Directory**, and select the **Pushdoc** marketplace.
3. Install **Pushdoc** and complete the browser OAuth sign-in flow at `pushdoc.dev`.

### Enable Automatically for a Repo
In a trusted repository's `.codex/config.toml`:

```toml
[plugins."pushdoc@pushdoc"]
enabled = true
```

## Packaging for the OpenAI Public Plugin Directory

Create a ZIP of the plugin root (`plugins/codex/`):

```bash
cd plugins/codex && zip -r ../../pushdoc-codex-plugin.zip plugin.json mcp.json assets skills README.md
```

Note: Public directory submission with a remote MCP server also requires completing the `/.well-known/openai-apps-challenge` domain verification and providing reviewer demo credentials, test cases, and a walkthrough video in the OpenAI developer portal.
