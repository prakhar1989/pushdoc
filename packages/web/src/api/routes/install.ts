import { Hono } from "hono";
import onboardingTemplate from "../../../../cli/skill/ONBOARDING.md?raw";
import skillTemplate from "../../../../cli/skill/SKILL.md?raw";
import { AGENT_DOC_PATHS, prefersMarkdown, renderTemplate } from "../agent-docs.js";
import { getAppOrigin, type AppEnv } from "../env.js";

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

# Install Agent SKILL.md for Claude Code, Antigravity, Codex, Cursor, and generic agents
SKILL_TMP="\$(mktemp)"
trap 'rm -f "\$SKILL_TMP"' EXIT
curl -fsSL "\$ORIGIN/skill.md" -o "\$SKILL_TMP"

for dir in \\
  "\$HOME/.claude/skills/pushdoc" \\
  "\$HOME/.gemini/antigravity/skills/pushdoc" \\
  "\$HOME/.codex/skills/pushdoc" \\
  "\$HOME/.cursor/skills/pushdoc" \\
  "\$HOME/.agents/skills/pushdoc"; do
  mkdir -p "\$dir"
  cp "\$SKILL_TMP" "\$dir/SKILL.md"
done

echo ""
echo "Installed pushdoc CLI -> \$BIN_PATH"
echo "Installed SKILL.md for Antigravity, Claude Code, Codex, and Cursor."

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

