import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

/**
 * The ONLY place in this app that knows how the model is reached.
 *
 * v1 shells out to the locally installed, already-logged-in `claude` CLI, so
 * pr-lens needs no API key -- and consequently cannot be deployed. To move to
 * the Anthropic Messages API later, replace the body of `runModel` and nothing
 * else: every caller only ever sees `(prompt) => Promise<string>`.
 */

export class ModelError extends Error {
  constructor(message: string, readonly detail?: string) {
    super(message);
    this.name = "ModelError";
  }
}

export interface RunModelOptions {
  /** Replaces Claude Code's default system prompt. Keeping this small is what
   *  makes a call cost ~$0.004 instead of ~$0.15. */
  system?: string;
  model?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Resolve the CLI once per process. */
let cachedBin: string | null = null;

function resolveClaudeBin(): string {
  if (cachedBin) return cachedBin;

  const override = process.env.CLAUDE_CLI_PATH;
  if (override) {
    if (!existsSync(override)) {
      throw new ModelError(`CLAUDE_CLI_PATH is set to "${override}" but no file is there.`);
    }
    return (cachedBin = override);
  }

  // Common install location on Windows / macOS / Linux, checked before we fall
  // back to bare PATH lookup (a Next dev server does not always inherit the
  // shell PATH that installed the CLI).
  const home = process.env.USERPROFILE || process.env.HOME || "";
  const candidates =
    process.platform === "win32"
      ? [path.join(home, ".local", "bin", "claude.exe")]
      : [path.join(home, ".local", "bin", "claude")];

  for (const candidate of candidates) {
    if (home && existsSync(candidate)) return (cachedBin = candidate);
  }

  return (cachedBin = process.platform === "win32" ? "claude.exe" : "claude");
}

const DEFAULT_SYSTEM = "You are a precise analysis engine. You reply with JSON only.";

export async function runModel(prompt: string, options: RunModelOptions = {}): Promise<string> {
  const {
    system = DEFAULT_SYSTEM,
    model = process.env.PR_LENS_MODEL || "sonnet",
    timeoutMs = 240_000,
    signal,
  } = options;

  const bin = resolveClaudeBin();

  // --tools "" and --system-prompt strip Claude Code's agent harness (tools,
  // skills, CLAUDE.md, MCP servers) that we have no use for here.
  const args = [
    "-p",
    "--output-format", "json",
    "--model", model,
    "--system-prompt", system,
    "--tools", "",
    "--setting-sources", "",
    "--strict-mcp-config",
  ];

  const raw = await new Promise<string>((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new ModelError(`The model did not answer within ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new ModelError("Cancelled."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (fn: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };

    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      finish(() =>
        reject(
          new ModelError(
            err.code === "ENOENT"
              ? `Could not find the \`claude\` CLI (tried "${bin}"). Install Claude Code and log in, or set CLAUDE_CLI_PATH.`
              : `Could not start the \`claude\` CLI: ${err.message}`,
          ),
        ),
      );
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      finish(() => {
        if (code !== 0) {
          reject(new ModelError(`The \`claude\` CLI exited with code ${code}.`, stderr.trim() || stdout.slice(0, 500)));
          return;
        }
        resolve(stdout);
      });
    });

    // The prompt goes on stdin, never argv: a budgeted diff runs to ~120 KB and
    // the Windows command line caps out near 32 KB.
    child.stdin.on("error", () => {/* surfaced by the close handler */});
    child.stdin.end(prompt, "utf8");
  });

  let envelope: {
    result?: string;
    is_error?: boolean;
    subtype?: string;
    total_cost_usd?: number;
  };
  try {
    envelope = JSON.parse(raw);
  } catch {
    throw new ModelError("The `claude` CLI returned output that was not JSON.", raw.slice(0, 500));
  }

  if (envelope.is_error || typeof envelope.result !== "string") {
    throw new ModelError(
      `The model call failed${envelope.subtype ? ` (${envelope.subtype})` : ""}.`,
      typeof envelope.result === "string" ? envelope.result.slice(0, 500) : undefined,
    );
  }

  if (typeof envelope.total_cost_usd === "number") {
    console.log(`[pr-lens] model call: $${envelope.total_cost_usd.toFixed(4)}`);
  }

  return envelope.result;
}
