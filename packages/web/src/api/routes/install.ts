import { Hono } from "hono";
import onboardingTemplate from "../../../../cli/skill/ONBOARDING.md?raw";
import skillTemplate from "../../../../cli/skill/SKILL.md?raw";
import diagramsSkillTemplate from "../../../../cli/skill/pushdoc-diagrams/SKILL.md?raw";
import diagramsArchRef from "../../../../cli/skill/pushdoc-diagrams/references/architecture-and-systems.md?raw";
import diagramsDataRef from "../../../../cli/skill/pushdoc-diagrams/references/data-and-strategy.md?raw";
import diagramsPlanningRef from "../../../../cli/skill/pushdoc-diagrams/references/planning-and-workflows.md?raw";
import { AGENT_DOC_PATHS, prefersMarkdown, renderTemplate } from "../agent-docs.js";
import { getAppOrigin, type AppEnv } from "../env.js";

const DIAGRAMS_SKILL_FILES: ReadonlyArray<{ path: string; content: string }> = [
  { path: "SKILL.md", content: diagramsSkillTemplate },
  { path: "references/architecture-and-systems.md", content: diagramsArchRef },
  { path: "references/data-and-strategy.md", content: diagramsDataRef },
  { path: "references/planning-and-workflows.md", content: diagramsPlanningRef },
];

function buildInstallScript(origin: string): string {
  return `#!/bin/sh
set -eu

ORIGIN="${origin}"
BIN_DIR="\${PUSHDOC_BIN_DIR:-\$HOME/.local/bin}"
BIN_PATH="\$BIN_DIR/pushdoc"
CONFIG_DIR="\${XDG_CONFIG_HOME:-\$HOME/.config}/pushdoc"
CONFIG_PATH="\$CONFIG_DIR/config.json"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 18) is required to run the pushdoc CLI." >&2
  exit 1
fi

echo "Installing pushdoc CLI to \$BIN_PATH..."
mkdir -p "\$BIN_DIR"
curl -fsSL "\$ORIGIN/cli.mjs" -o "\$BIN_DIR/pushdoc.mjs"
cat <<'EOF' > "\$BIN_PATH"
#!/bin/sh
exec node "\$(dirname "\$0")/pushdoc.mjs" "\$@"
EOF
chmod +x "\$BIN_PATH" "\$BIN_DIR/pushdoc.mjs"

# Seed default endpoint URL while preserving any existing token
mkdir -p "\$CONFIG_DIR"
chmod 700 "\$CONFIG_DIR"
node -e '
  const fs = require("node:fs");
  const path = process.argv[1];
  const origin = process.argv[2];
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(path, "utf8")); } catch {}
  if (!cfg.url) cfg.url = origin;
  fs.writeFileSync(path, JSON.stringify(cfg, null, 2) + "\\n", { mode: 0o600 });
' "\$CONFIG_PATH" "\$ORIGIN"

# Install Agent skills (pushdoc + pushdoc-diagrams) for Claude Code, Antigravity, Codex, Cursor, and generic agents
SKILL_TMP_DIR="\$(mktemp -d)"
trap 'rm -rf "\$SKILL_TMP_DIR"' EXIT
curl -fsSL "\$ORIGIN/skill.md" -o "\$SKILL_TMP_DIR/pushdoc-SKILL.md"
mkdir -p "\$SKILL_TMP_DIR/pushdoc-diagrams/references"
curl -fsSL "\$ORIGIN/skills/pushdoc-diagrams/SKILL.md" -o "\$SKILL_TMP_DIR/pushdoc-diagrams/SKILL.md"
curl -fsSL "\$ORIGIN/skills/pushdoc-diagrams/references/architecture-and-systems.md" -o "\$SKILL_TMP_DIR/pushdoc-diagrams/references/architecture-and-systems.md"
curl -fsSL "\$ORIGIN/skills/pushdoc-diagrams/references/data-and-strategy.md" -o "\$SKILL_TMP_DIR/pushdoc-diagrams/references/data-and-strategy.md"
curl -fsSL "\$ORIGIN/skills/pushdoc-diagrams/references/planning-and-workflows.md" -o "\$SKILL_TMP_DIR/pushdoc-diagrams/references/planning-and-workflows.md"

for root in \\
  "\$HOME/.claude/skills" \\
  "\$HOME/.gemini/antigravity/skills" \\
  "\$HOME/.codex/skills" \\
  "\$HOME/.cursor/skills" \\
  "\$HOME/.agents/skills"; do
  mkdir -p "\$root/pushdoc" "\$root/pushdoc-diagrams/references"
  cp "\$SKILL_TMP_DIR/pushdoc-SKILL.md" "\$root/pushdoc/SKILL.md"
  cp "\$SKILL_TMP_DIR/pushdoc-diagrams/SKILL.md" "\$root/pushdoc-diagrams/SKILL.md"
  cp "\$SKILL_TMP_DIR/pushdoc-diagrams/references/architecture-and-systems.md" "\$root/pushdoc-diagrams/references/architecture-and-systems.md"
  cp "\$SKILL_TMP_DIR/pushdoc-diagrams/references/data-and-strategy.md" "\$root/pushdoc-diagrams/references/data-and-strategy.md"
  cp "\$SKILL_TMP_DIR/pushdoc-diagrams/references/planning-and-workflows.md" "\$root/pushdoc-diagrams/references/planning-and-workflows.md"
done

echo ""
echo "Installed pushdoc CLI -> \$BIN_PATH"
echo "Installed pushdoc & pushdoc-diagrams skills for Antigravity, Claude Code, Codex, and Cursor."

case ":\$PATH:" in
  *":\$BIN_DIR:"*) ;;
  *)
    echo ""
    echo "Note: \$BIN_DIR is not in your PATH yet. Add this to your shell profile:"
    echo "  export PATH=\\"\$BIN_DIR:\\\$PATH\\""
    ;;
esac

echo ""
echo "Next step — sign in:"
echo "  \$BIN_PATH login"
`;
}

export const installRoutes = new Hono<AppEnv>();

installRoutes.get("/install.sh", (c) => {
  const origin = getAppOrigin(c.env, c.req.raw);
  return c.text(buildInstallScript(origin), 200, {
    "Content-Type": "text/x-shellscript; charset=utf-8",
    "Cache-Control": "public, max-age=300",
  });
});

installRoutes.get("/skill.md", (c) => {
  const origin = getAppOrigin(c.env, c.req.raw);
  const rendered = renderTemplate(skillTemplate, origin);
  return c.text(rendered, 200, {
    "Content-Type": "text/markdown; charset=utf-8",
    "Cache-Control": "public, max-age=300",
  });
});

for (const file of DIAGRAMS_SKILL_FILES) {
  installRoutes.get(`/skills/pushdoc-diagrams/${file.path}`, (c) => {
    const origin = getAppOrigin(c.env, c.req.raw);
    const rendered = renderTemplate(file.content, origin);
    return c.text(rendered, 200, {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    });
  });
}

function onboardingResponse(origin: string): Response {
  return new Response(renderTemplate(onboardingTemplate, origin), {
    status: 200,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      Vary: "Accept",
    },
  });
}

// Agent-readable onboarding instructions at the paths agents commonly probe
for (const path of AGENT_DOC_PATHS) {
  installRoutes.get(path, (c) =>
    onboardingResponse(getAppOrigin(c.env, c.req.raw))
  );
}

// Coding agents fetch "/" without running JS: give them Markdown, browsers get the SPA
installRoutes.get("/", async (c) => {
  const origin = getAppOrigin(c.env, c.req.raw);
  if (prefersMarkdown(c.req.header("Accept"))) {
    return onboardingResponse(origin);
  }
  const assetRes = await c.env.ASSETS.fetch(c.req.raw);
  const res = new Response(assetRes.body, assetRes);
  res.headers.append("Vary", "Accept");
  res.headers.append(
    "Link",
    `<${origin}/llms.txt>; rel="alternate"; type="text/markdown"`
  );
  return res;
});

// Don't let the SPA fallback answer discovery probes with a misleading 200
installRoutes.all("/.well-known/*", (c) =>
  c.text("Not Found", 404, { "Cache-Control": "public, max-age=300" })
);

