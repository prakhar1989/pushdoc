import { Hono } from "hono";
import skillTemplate from "../../../../cli/skill/SKILL.md?raw";
import { getAppOrigin, type AppEnv } from "../env.js";

function buildInstallScript(origin: string): string {
  return `#!/bin/sh
set -eu

ORIGIN="${origin}"
BIN_DIR="\${ARTIFACTS_BIN_DIR:-\$HOME/.local/bin}"
BIN_PATH="\$BIN_DIR/artifacts"
CONFIG_DIR="\${XDG_CONFIG_HOME:-\$HOME/.config}/artifacts"
CONFIG_PATH="\$CONFIG_DIR/config.json"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 18) is required to run the artifacts CLI." >&2
  exit 1
fi

echo "Installing artifacts CLI to \$BIN_PATH..."
mkdir -p "\$BIN_DIR"
curl -fsSL "\$ORIGIN/cli.mjs" -o "\$BIN_DIR/artifacts.mjs"
cat <<'EOF' > "\$BIN_PATH"
#!/bin/sh
exec node "\$(dirname "\$0")/artifacts.mjs" "\$@"
EOF
chmod +x "\$BIN_PATH" "\$BIN_DIR/artifacts.mjs"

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
  "\$HOME/.claude/skills/artifacts" \\
  "\$HOME/.gemini/antigravity/skills/artifacts" \\
  "\$HOME/.codex/skills/artifacts" \\
  "\$HOME/.cursor/skills/artifacts" \\
  "\$HOME/.agents/skills/artifacts"; do
  mkdir -p "\$dir"
  cp "\$SKILL_TMP" "\$dir/SKILL.md"
done

echo ""
echo "Installed artifacts CLI -> \$BIN_PATH"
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
  const rendered = skillTemplate.replaceAll("{{ORIGIN}}", origin);
  return c.text(rendered, 200, {
    "Content-Type": "text/markdown; charset=utf-8",
    "Cache-Control": "public, max-age=300",
  });
});
