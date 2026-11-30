import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MODEL_PRICING_PER_1M = {
  "gemini-4-hydrogen": {
    inputUncached: 1.5,
    cacheRead: 0.075,
    output: 7.5,
  },
  "gemini-3.1-pro": {
    inputUncached: 2.0,
    cacheRead: 0.2,
    output: 12.0,
  },
};

function sanitizePreview(value, maxLen = 120) {
  const singleLine = String(value).replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function summarizeToolParameters(params) {
  if (!params || typeof params !== "object") return "";
  const preferredKeys = [
    "CommandLine",
    "Path",
    "TargetFile",
    "AbsolutePath",
    "Query",
    "Url",
    "Pattern",
  ];
  for (const key of preferredKeys) {
    if (typeof params[key] === "string" && params[key].trim()) {
      return sanitizePreview(params[key]);
    }
  }
  const serialized = JSON.stringify(params);
  return serialized === "{}" ? "" : sanitizePreview(serialized);
}

/**
 * Parses `agy --output-format stream-json` NDJSON lines into init, completed tool calls, and result.
 */
export function parseStreamEvents(ndjsonText) {
  let init = null;
  let result = null;
  const toolCalls = [];

  if (typeof ndjsonText !== "string" || !ndjsonText.trim()) {
    return { init, toolCalls, result };
  }

  for (const rawLine of ndjsonText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;

    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }

    if (parsed.event === "init" && parsed.init) {
      init = parsed.init;
    } else if (parsed.event === "step_update" && parsed.step_update) {
      const step = parsed.step_update;
      if (step.step_type === "tool" && step.state === "DONE") {
        const toolInfo = step.tool_info ?? {};
        toolCalls.push({
          stepIndex: step.step_index ?? null,
          name: step.tool_name ?? toolInfo.name ?? "unknown",
          summary: summarizeToolParameters(toolInfo.parameters),
          durationSeconds:
            typeof step.duration_seconds === "number" ? step.duration_seconds : null,
          error: toolInfo.error ?? null,
        });
      }
    } else if (parsed.event === "result" && parsed.result) {
      result = parsed.result;
    }
  }

  return { init, toolCalls, result };
}

/**
 * Estimates USD API cost for models with known Google AI Studio token pricing.
 * Note: `agy` reports `input_tokens` (uncached) and `cache_read_tokens` as
 * separate counts, while `output_tokens` includes `thinking_tokens`.
 */
export function estimateCostUsd(model, usage) {
  if (!model || !usage || typeof usage !== "object") return null;

  const normalized = String(model).toLowerCase();
  const pricingKey = Object.keys(MODEL_PRICING_PER_1M).find((prefix) =>
    normalized.startsWith(prefix)
  );
  if (!pricingKey) return null;

  const rates = MODEL_PRICING_PER_1M[pricingKey];
  const uncachedInputTokens = Number(usage.input_tokens ?? 0);
  const cacheReadTokens = Number(usage.cache_read_tokens ?? 0);
  const outputTokens = Number(usage.output_tokens ?? 0);

  if (
    !Number.isFinite(uncachedInputTokens) ||
    !Number.isFinite(cacheReadTokens) ||
    !Number.isFinite(outputTokens)
  ) {
    return null;
  }

  const cost =
    (Math.max(0, uncachedInputTokens) / 1_000_000) * rates.inputUncached +
    (Math.max(0, cacheReadTokens) / 1_000_000) * rates.cacheRead +
    (Math.max(0, outputTokens) / 1_000_000) * rates.output;

  return cost;
}

function formatNumber(n) {
  return typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("en-US") : "?";
}

/**
 * Formats the agent response, token/cost metrics, and collapsible tool trace into Markdown.
 */
export function formatRunReport({ model, result, toolCalls }) {
  const lines = ["## Pushdoc Docs Sync", ""];

  const responseText = result?.response?.trim();
  if (responseText) {
    lines.push(responseText, "");
  } else {
    lines.push("_No text response emitted by agent._", "");
  }

  const usage = result?.usage ?? {};
  const costUsd = estimateCostUsd(model, usage);
  const costLabel = costUsd === null ? "n/a" : `$${costUsd.toFixed(4)}`;
  const durationLabel =
    typeof result?.duration_seconds === "number"
      ? `${result.duration_seconds.toFixed(2)}s`
      : "?";

  lines.push("### Run Stats", "");
  lines.push("| Metric | Value |");
  lines.push("|---|---|");
  lines.push(`| Model | \`${model || "unknown"}\` |`);
  lines.push(`| Status | \`${result?.status ?? "UNKNOWN"}\` |`);
  lines.push(`| Duration | ${durationLabel} |`);
  lines.push(`| Turns | ${formatNumber(result?.num_turns)} |`);
  lines.push(
    `| Input tokens | ${formatNumber(usage.input_tokens)} uncached + ${formatNumber(usage.cache_read_tokens)} cached |`
  );
  lines.push(
    `| Output tokens | ${formatNumber(usage.output_tokens)} (${formatNumber(usage.thinking_tokens)} thinking) |`
  );
  lines.push(`| Total tokens | ${formatNumber(usage.total_tokens)} |`);
  lines.push(`| Estimated API cost | ${costLabel} |`);
  lines.push("");

  const calls = Array.isArray(toolCalls) ? toolCalls : [];
  lines.push(`<details><summary>Tool trace (${calls.length} calls)</summary>`, "");
  if (calls.length === 0) {
    lines.push("No tool calls recorded.");
  } else {
    for (const [idx, call] of calls.entries()) {
      const dur =
        typeof call.durationSeconds === "number"
          ? ` (${call.durationSeconds.toFixed(2)}s)`
          : "";
      const preview = call.summary ? ` — \`${call.summary.replace(/`/g, "'")}\`` : "";
      const errSuffix = call.error
        ? ` **[ERROR: ${sanitizePreview(call.error.message ?? call.error, 80)}]**`
        : "";
      lines.push(`${idx + 1}. \`${call.name}\`${preview}${dur}${errSuffix}`);
    }
  }
  lines.push("", "</details>");

  return lines.join("\n");
}

function parseArgs(argv) {
  const args = {
    streamPath: "",
    model: "",
    summaryFile: process.env.GITHUB_STEP_SUMMARY || null,
    agyExit: 0,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--stream" && argv[i + 1]) {
      args.streamPath = argv[++i];
    } else if (arg === "--model" && argv[i + 1]) {
      args.model = argv[++i];
    } else if (arg === "--summary-file" && argv[i + 1]) {
      args.summaryFile = argv[++i];
    } else if (arg === "--agy-exit" && argv[i + 1]) {
      args.agyExit = Number(argv[++i]);
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }

  if (!args.streamPath) {
    throw new Error("Missing required --stream <path> argument.");
  }

  return args;
}

export function main(argv = process.argv.slice(2)) {
  const { streamPath, model, summaryFile, agyExit } = parseArgs(argv);
  const raw = readFileSync(streamPath, "utf8");
  const { init, toolCalls, result } = parseStreamEvents(raw);
  const resolvedModel = model || init?.model || "unknown";

  const report = formatRunReport({
    model: resolvedModel,
    result,
    toolCalls,
  });

  console.log(report);
  if (summaryFile) {
    appendFileSync(summaryFile, `${report}\n`, "utf8");
  }

  const status = result?.status ?? "UNKNOWN";
  if (!result || status !== "SUCCESS" || agyExit !== 0) {
    const errMsg = result?.error || "No terminal result event received.";
    console.error(
      `::error::Antigravity CLI failed (status=${status}, exit=${agyExit}): ${errMsg}`
    );
    process.exit(1);
  }
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  main();
}
