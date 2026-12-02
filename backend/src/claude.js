// Anthropic client. The key comes from ANTHROPIC_API_KEY only; it is never logged,
// stored, or sent to the browser.
import Anthropic from "@anthropic-ai/sdk";

export const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
// Server-side fallback: if the model declines a request, the API retries it on a
// fallback model chosen by refusal category, inside the same call.
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
let fallbacksSupported = process.env.CLAUDE_FALLBACKS !== "off";

let client;
export function anthropic() {
  if (!process.env.ANTHROPIC_API_KEY) {
    const err = new Error("ANTHROPIC_API_KEY is not set on the server, so the assistant is unavailable.");
    err.status = 503;
    throw err;
  }
  return (client ||= new Anthropic());
}

export const hasKey = () => !!process.env.ANTHROPIC_API_KEY;
// The assistant works with an API key, or in local CLI test mode (CLAUDE_PROVIDER=cli).
export const assistantAvailable = () => hasKey() || process.env.CLAUDE_PROVIDER === "cli";
export const provider = () => (process.env.CLAUDE_PROVIDER === "cli" ? "claude-code-cli" : "anthropic-api");

/** Streamed request (avoids HTTP timeouts on long answers); returns the final message. */
export async function createMessage(params, { signal } = {}) {
  const c = anthropic();
  const opts = signal ? { signal } : undefined;
  if (fallbacksSupported) {
    try {
      return await c.beta.messages.stream({ ...params, betas: [FALLBACK_BETA], fallbacks: "default" }, opts).finalMessage();
    } catch (e) {
      // If this account/model doesn't accept the fallback beta, carry on without it.
      if (signal?.aborted) throw cancelled();
      if (!(e instanceof Anthropic.BadRequestError) || !/fallback|beta/i.test(e.message)) throw friendly(e);
      console.warn("Server-side fallbacks not accepted; continuing without them:", e.message);
      fallbacksSupported = false;
    }
  }
  try {
    return await c.beta.messages.stream(params, opts).finalMessage();
  } catch (e) {
    if (signal?.aborted) throw cancelled();
    throw friendly(e);
  }
}

function friendly(e) {
  if (e instanceof Anthropic.AuthenticationError) return Object.assign(new Error("The Anthropic API key was rejected. Check ANTHROPIC_API_KEY."), { status: 502 });
  if (e instanceof Anthropic.RateLimitError) return Object.assign(new Error("The Anthropic API is rate-limiting us. Try again in a moment."), { status: 503 });
  if (e instanceof Anthropic.APIError) return Object.assign(new Error(`Anthropic API error${e.status ? ` ${e.status}` : ""}: ${e.message}`), { status: 502 });
  return e;
}

export const cancelled = () => Object.assign(new Error("Stopped."), { status: 499, cancelled: true });
