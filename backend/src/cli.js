// LOCAL TESTING ONLY: send requests through the Claude Code CLI (`claude -p`), using the
// developer's own Claude Code login instead of an API key. Enabled with CLAUDE_PROVIDER=cli.
// Not for deployment: the brief requires the Anthropic API with your own key, and the
// CLI path has no API citations or tool calls, so it emulates both with structured JSON.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CLI_ENABLED = process.env.CLAUDE_PROVIDER === "cli";

function cliPath() {
  if (process.env.CLAUDE_CLI_PATH) return process.env.CLAUDE_CLI_PATH.replace(/^~(?=\/)/, os.homedir());
  const local = path.join(os.homedir(), ".local", "bin", "claude");
  return fs.existsSync(local) ? local : "claude";
}

/**
 * One headless call. No built-in tools by default (the model cannot read files, run
 * commands or browse), no user/project settings, no MCP servers, no saved session.
 * Runs in an empty temp folder. Returns the parsed structured output.
 */
export function runCli({ system, prompt, schema, model, tools = "", cwd, timeoutMs = 240_000, signal }) {
  const dir = cwd || fs.mkdtempSync(path.join(os.tmpdir(), "cf-cli-"));
  const args = [
    "-p",
    "--model", model,
    "--tools", tools,
    "--output-format", "json",
    "--no-session-persistence",
    "--setting-sources", "",
    "--strict-mcp-config",
    "--system-prompt", system,
    "--json-schema", JSON.stringify(schema),
  ];
  if (tools) args.push("--allowedTools", tools);
  // Use the Claude Code login, never an API key that happens to be in the environment.
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;

  return new Promise((resolve, reject) => {
    const child = spawn(cliPath(), args, { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(Object.assign(new Error("The Claude CLI took too long to answer."), { status: 504 }));
    }, timeoutMs);
    const onAbort = () => {
      child.kill("SIGTERM");
      clearTimeout(timer);
      reject(Object.assign(new Error("Stopped."), { status: 499, cancelled: true }));
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(Object.assign(new Error(`Could not start the Claude CLI (${e.message}). Install it or set CLAUDE_CLI_PATH.`), { status: 503 }));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (!cwd) fs.rm(dir, { recursive: true, force: true }, () => {});
      if (signal?.aborted) return;
      let data;
      try {
        data = JSON.parse(out);
      } catch {
        return reject(Object.assign(new Error(`Claude CLI failed (exit ${code}): ${(err || out).slice(0, 400)}`), { status: 502 }));
      }
      if (data.is_error || !data.structured_output) {
        return reject(Object.assign(new Error(`Claude CLI error: ${String(data.result || data.subtype || "no structured output").slice(0, 400)}`), { status: 502 }));
      }
      resolve({ output: data.structured_output, cost: data.total_cost_usd });
    });
    child.stdin.end(prompt);
  });
}
