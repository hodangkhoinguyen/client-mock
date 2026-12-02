// OPTIONAL: run the assistant on OpenAI instead of Claude (AI_PROVIDER=openai).
// The brief asks for Claude through the Anthropic API; this is an opt-in alternative.
// OpenAI has no equivalent of Anthropic's document citations, so this uses the same
// structured-JSON reply format as the local CLI test mode: answer pieces that point at
// numbered blocks, plus tool "actions" the server runs and validates itself.
export const OPENAI_ENABLED = String(process.env.AI_PROVIDER || "").toLowerCase() === "openai";
// Set OPENAI_MODEL to a current model your key can use (any model that supports structured outputs).
export const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4.1";
const BASE = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");

export const openaiAvailable = () => OPENAI_ENABLED && !!process.env.OPENAI_API_KEY;

/**
 * One request with a strict JSON-schema reply. `attachments` are extra content parts
 * (an image or a PDF) placed before the prompt, used for transcribing scans.
 */
export async function runOpenAI({ system, prompt, schema, signal, attachments = [] }) {
  if (!process.env.OPENAI_API_KEY) {
    throw Object.assign(new Error("OPENAI_API_KEY is not set on the server, so the assistant is unavailable."), { status: 503 });
  }
  const body = {
    model: OPENAI_MODEL,
    messages: [
      { role: "system", content: system },
      { role: "user", content: attachments.length ? [...attachments, { type: "text", text: prompt }] : prompt },
    ],
    response_format: { type: "json_schema", json_schema: { name: "reply", strict: true, schema } },
  };
  let res;
  try {
    res = await fetch(`${BASE}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw Object.assign(new Error("Stopped."), { status: 499, cancelled: true });
    throw Object.assign(new Error(`Could not reach the OpenAI API (${e.message}).`), { status: 502 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error?.message || res.statusText;
    if (res.status === 401) throw Object.assign(new Error("The OpenAI API key was rejected. Check OPENAI_API_KEY."), { status: 502 });
    if (res.status === 429) throw Object.assign(new Error(`OpenAI is rate-limiting or out of credit: ${msg}`), { status: 503 });
    throw Object.assign(new Error(`OpenAI API error ${res.status}: ${msg}`), { status: 502 });
  }
  const msg = data.choices?.[0]?.message;
  if (msg?.refusal) throw Object.assign(new Error(`The model declined: ${msg.refusal}`), { status: 502 });
  if (data.choices?.[0]?.finish_reason === "length") throw Object.assign(new Error("The answer was cut off because it was too long."), { status: 502 });
  try {
    return { output: JSON.parse(msg?.content || "") };
  } catch {
    throw Object.assign(new Error("OpenAI returned a reply that wasn't valid JSON."), { status: 502 });
  }
}

/** Content part for a scan or photo. */
export function fileAttachment(buffer, mime) {
  const b64 = buffer.toString("base64");
  if (mime === "application/pdf") return { type: "file", file: { filename: "scan.pdf", file_data: `data:application/pdf;base64,${b64}` } };
  return { type: "image_url", image_url: { url: `data:${mime};base64,${b64}` } };
}
