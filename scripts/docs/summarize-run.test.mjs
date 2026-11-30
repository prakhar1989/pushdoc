import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  estimateCostUsd,
  formatRunReport,
  parseStreamEvents,
} from "./summarize-run.mjs";

describe("parseStreamEvents", () => {
  const sampleNdjson = [
    JSON.stringify({
      event: "init",
      conversation_id: "conv-1",
      init: {
        cwd: "/repo",
        model: "gemini-3.1-pro-low",
        tools: ["read_file", "run_command"],
        permission_mode: "always-proceed",
      },
    }),
    JSON.stringify({
      event: "step_update",
      step_update: {
        step_index: 1,
        state: "ACTIVE",
        step_type: "tool",
        tool_name: "read_file",
      },
    }),
    JSON.stringify({
      event: "step_update",
      step_update: {
        step_index: 1,
        state: "DONE",
        step_type: "tool",
        tool_name: "read_file",
        duration_seconds: 0.12,
        tool_info: {
          name: "read_file",
          parameters: { Path: "/repo/AGENTS.md" },
        },
      },
    }),
    JSON.stringify({
      event: "step_update",
      step_update: {
        step_index: 2,
        state: "DONE",
        step_type: "tool",
        tool_name: "run_command",
        duration_seconds: 1.45,
        tool_info: {
          name: "run_command",
          parameters: { CommandLine: "pushdoc push /tmp/arch.md --json" },
        },
      },
    }),
    JSON.stringify({
      event: "result",
      result: {
        status: "SUCCESS",
        response: "Published architecture and changelog docs.",
        duration_seconds: 42.5,
        num_turns: 1,
        usage: {
          input_tokens: 100000,
          cache_read_tokens: 80000,
          output_tokens: 5000,
          thinking_tokens: 2000,
          total_tokens: 105000,
        },
      },
    }),
  ].join("\n");

  it("extracts init, completed tool calls, and terminal result", () => {
    const parsed = parseStreamEvents(sampleNdjson);
    assert.equal(parsed.init?.model, "gemini-3.1-pro-low");
    assert.equal(parsed.toolCalls.length, 2);
    assert.deepEqual(
      parsed.toolCalls.map((t) => ({ name: t.name, summary: t.summary })),
      [
        { name: "read_file", summary: "/repo/AGENTS.md" },
        { name: "run_command", summary: "pushdoc push /tmp/arch.md --json" },
      ]
    );
    assert.equal(parsed.result?.status, "SUCCESS");
    assert.equal(parsed.result?.usage?.total_tokens, 105000);
  });

  it("ignores blank or malformed lines gracefully", () => {
    const parsed = parseStreamEvents("\nnot-json\n{}\n");
    assert.equal(parsed.init, null);
    assert.equal(parsed.toolCalls.length, 0);
    assert.equal(parsed.result, null);
  });
});

describe("estimateCostUsd", () => {
  it("computes Gemini 4 Hydrogen cost with separate uncached and cache-read counts", () => {
    const cost = estimateCostUsd("gemini-4-hydrogen-medium", {
      input_tokens: 62_843,
      cache_read_tokens: 457_933,
      output_tokens: 8_534,
      thinking_tokens: 3_329,
    });
    // uncached input: 62,843 * $1.50/1M = $0.0942645
    // cache read: 457,933 * $0.075/1M = $0.034344975
    // output: 8,534 * $7.50/1M = $0.064005
    // total = $0.192614475
    assert.ok(cost !== null);
    assert.ok(Math.abs(cost - 0.192614475) < 1e-9);
  });

  it("computes Gemini 3.1 Pro cost without double-counting thinking tokens", () => {
    const cost = estimateCostUsd("gemini-3.1-pro-low", {
      input_tokens: 100_000,
      cache_read_tokens: 80_000,
      output_tokens: 5_000,
      thinking_tokens: 2_000,
    });
    // uncached input: 100k * $2/1M = $0.20
    // cache read: 80k * $0.20/1M = $0.016
    // output: 5k * $12/1M = $0.06
    // total = $0.276
    assert.ok(cost !== null);
    assert.ok(Math.abs(cost - 0.276) < 1e-9);
  });

  it("returns null for models without configured pricing", () => {
    const cost = estimateCostUsd("gemini-3.7-flash-high", {
      input_tokens: 1000,
      output_tokens: 500,
    });
    assert.equal(cost, null);
  });
});

describe("formatRunReport", () => {
  it("renders response, run stats table, cost, and collapsible tool trace", () => {
    const report = formatRunReport({
      model: "gemini-3.1-pro-low",
      result: {
        status: "SUCCESS",
        response: "Updated both docs cleanly.",
        duration_seconds: 76.1,
        num_turns: 1,
        usage: {
          input_tokens: 100_000,
          cache_read_tokens: 80_000,
          output_tokens: 5_000,
          thinking_tokens: 2_000,
          total_tokens: 105_000,
        },
      },
      toolCalls: [
        {
          stepIndex: 1,
          name: "read_file",
          summary: "/repo/AGENTS.md",
          durationSeconds: 0.12,
          error: null,
        },
      ],
    });

    assert.match(report, /Updated both docs cleanly\./);
    assert.match(report, /`gemini-3\.1-pro-low`/);
    assert.match(report, /100,000 uncached \+ 80,000 cached/);
    assert.match(report, /5,000 \(2,000 thinking\)/);
    assert.match(report, /\$0\.2760/);
    assert.match(report, /Tool trace \(1 calls\)/);
    assert.match(report, /`read_file` — `\/repo\/AGENTS\.md` \(0\.12s\)/);
  });
});
