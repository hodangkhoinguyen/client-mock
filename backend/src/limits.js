// Limits on questions to the assistant, so nobody (or no bot) can run up the AI bill.
//  - per visitor (IP address): CHAT_LIMIT_PER_VISITOR questions per CHAT_LIMIT_WINDOW_MIN minutes
//  - whole app: CHAT_LIMIT_PER_DAY questions per day (UTC), kept on disk so restarts don't reset it
//  - at once: CHAT_MAX_CONCURRENT answers being worked on at the same time
// Set a limit to 0 to switch it off. Only the assistant is limited; browsing and editing are not.
import fs from "node:fs";
import path from "node:path";
import { STORAGE_DIR } from "./storage.js";

const num = (v, d) => (v === undefined || v === "" || Number.isNaN(Number(v)) ? d : Number(v));
export const LIMITS = {
  perVisitor: num(process.env.CHAT_LIMIT_PER_VISITOR, 30),
  windowMin: num(process.env.CHAT_LIMIT_WINDOW_MIN, 10),
  perDay: num(process.env.CHAT_LIMIT_PER_DAY, 300),
  concurrent: num(process.env.CHAT_MAX_CONCURRENT, 3),
};

const visits = new Map(); // ip -> [timestamps]
let running = 0;
const usageFile = path.join(STORAGE_DIR, "usage.json");
const today = () => new Date().toISOString().slice(0, 10);

function readUsage() {
  try {
    const u = JSON.parse(fs.readFileSync(usageFile, "utf8"));
    return u.day === today() ? u : { day: today(), questions: 0 };
  } catch {
    return { day: today(), questions: 0 };
  }
}
function writeUsage(u) {
  try {
    fs.writeFileSync(usageFile, JSON.stringify(u));
  } catch {}
}

const tooMany = (message, retryAfterSec) => Object.assign(new Error(message), { status: 429, retryAfter: retryAfterSec });

/**
 * Call before answering. Returns a release() to call when the answer is finished (or fails).
 * Throws a 429 error with a plain-language message when a limit is reached.
 */
export function admitQuestion(ip) {
  const now = Date.now();

  const windowMs = LIMITS.windowMin * 60_000;
  const recent = (visits.get(ip) || []).filter((t) => now - t < windowMs);
  if (LIMITS.perVisitor > 0) {
    if (recent.length >= LIMITS.perVisitor) {
      const wait = Math.ceil((windowMs - (now - recent[0])) / 60_000);
      throw tooMany(`You've asked ${LIMITS.perVisitor} questions in ${LIMITS.windowMin} minutes. Please wait about ${wait} minute${wait === 1 ? "" : "s"}.`, wait * 60);
    }
  }

  const usage = readUsage();
  if (LIMITS.perDay > 0 && usage.questions >= LIMITS.perDay) {
    throw tooMany(`The assistant has reached today's limit of ${LIMITS.perDay} questions. It resets at midnight UTC.`, 3600);
  }

  if (LIMITS.concurrent > 0 && running >= LIMITS.concurrent) {
    throw tooMany("The assistant is busy answering other questions. Please try again in a moment.", 15);
  }

  // Admitted: only now does the question count toward the limits.
  recent.push(now);
  visits.set(ip, recent);
  running++;
  usage.questions++;
  writeUsage(usage);
  let released = false;
  return () => {
    if (!released) running--;
    released = true;
  };
}

// Forget old visitor entries now and then so memory stays small.
setInterval(() => {
  const cutoff = Date.now() - LIMITS.windowMin * 60_000;
  for (const [ip, ts] of visits) {
    const keep = ts.filter((t) => t > cutoff);
    keep.length ? visits.set(ip, keep) : visits.delete(ip);
  }
}, 60_000).unref();
