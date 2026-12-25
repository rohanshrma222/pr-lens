import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export class GitHubError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "GitHubError";
  }
}

export interface PrRef {
  owner: string;
  repo: string;
  number: number;
}

export interface PrFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
  truncated: boolean;
}

export interface LinkedIssue {
  number: number;
  title: string;
  body: string;
}

/** What the diff budget had to leave out, so the UI can admit it. */
export interface DiffBudget {
  /** What GitHub says the PR changed -- not what we managed to fetch. */
  totalChangedFiles: number;
  includedFiles: number;
  skippedAsNoise: string[];
  skippedForSize: string[];
  truncatedFiles: string[];
  /** Files past the pagination cap that were never even listed. */
  notFetched: number;
  patchBytes: number;
}

export interface PrBundle {
  ref: PrRef;
  url: string;
  title: string;
  body: string;
  author: string;
  state: string;
  merged: boolean;
  baseRef: string;
  headRef: string;
  headSha: string;
  additions: number;
  deletions: number;
  linkedIssues: LinkedIssue[];
  files: PrFile[];
  budget: DiffBudget;
}

/* ------------------------------------------------------------------ parsing */

/**
 * Accepts a full PR URL (with trailing /files, #discussion anchors, query
 * strings) or the shorthand `owner/repo#123`.
 */
export function parsePrUrl(input: string): PrRef {
  const raw = input.trim();
  if (!raw) throw new GitHubError("Paste a pull request URL first.");

  const shorthand = raw.match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/);
  if (shorthand) {
    return { owner: shorthand[1], repo: shorthand[2], number: Number(shorthand[3]) };
  }

  const urlMatch = raw.match(
    /github\.com\/([\w.-]+)\/([\w.-]+)\/(?:pull|pulls)\/(\d+)/i,
  );
  if (urlMatch) {
    return { owner: urlMatch[1], repo: urlMatch[2], number: Number(urlMatch[3]) };
  }

  throw new GitHubError(
    "That does not look like a pull request. Try https://github.com/owner/repo/pull/123",
  );
}

/* --------------------------------------------------------------------- auth */

let tokenPromise: Promise<string | null> | null = null;

/** GITHUB_TOKEN if set, otherwise borrow the token from a logged-in `gh`. */
async function getToken(): Promise<string | null> {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;

  tokenPromise ??= execFileAsync("gh", ["auth", "token"], { windowsHide: true })
    .then(({ stdout }) => stdout.trim() || null)
    .catch(() => null);

  return tokenPromise;
}

async function gh<T>(path: string): Promise<T> {
  const token = await getToken();
  const response = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "pr-lens",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });

  if (!response.ok) {
    const hint =
      response.status === 404
        ? "No such pull request, or the repository is private and the local `gh` login cannot see it."
        : response.status === 403
          ? "GitHub rate limit reached. Set GITHUB_TOKEN, or run `gh auth login`."
          : await response.text().then((t) => t.slice(0, 200)).catch(() => "");
    throw new GitHubError(`GitHub returned ${response.status}. ${hint}`, response.status);
  }

  return response.json() as Promise<T>;
}

/* ------------------------------------------------------------------- budget */

const NOISE_PATTERNS: RegExp[] = [
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|npm-shrinkwrap\.json)$/i,
  /(^|\/)(Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock|go\.sum|uv\.lock)$/i,
  /(^|\/)(dist|build|out|vendor|node_modules|__snapshots__|coverage)\//i,
  /\.(min\.js|min\.css|map)$/i,
  /\.(generated|gen)\.[\w]+$/i,
  /\.pb\.(go|ts|js)$/i,
];

/** Source files carry the most meaning; docs and config the least. */
function priority(path: string): number {
  if (/\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|rb|php|c|h|cc|cpp|cs|scala|ex|exs)$/i.test(path)) {
    return /(^|\/)(__tests__|tests?)\//i.test(path) || /\.(test|spec)\./i.test(path) ? 2 : 3;
  }
  if (/\.(json|ya?ml|toml|sql|graphql|proto|css|scss)$/i.test(path)) return 1;
  return 0;
}

const MAX_PATCH_BYTES = 120_000;
const MAX_FILES = 60;
const MAX_PATCH_LINES_PER_FILE = 200;

function truncatePatch(patch: string): { patch: string; truncated: boolean } {
  const lines = patch.split("\n");
  if (lines.length <= MAX_PATCH_LINES_PER_FILE) return { patch, truncated: false };
  return {
    patch:
      lines.slice(0, MAX_PATCH_LINES_PER_FILE).join("\n") +
      `\n... [pr-lens truncated ${lines.length - MAX_PATCH_LINES_PER_FILE} more diff lines in this file]`,
    truncated: true,
  };
}

interface ApiFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

/**
 * Trims a PR down to something a model can read well, and records exactly what
 * was left out. Honest partial coverage beats a confident half-reading.
 */
export function budgetDiff(
  apiFiles: ApiFile[],
  totalChangedFiles: number = apiFiles.length,
): { files: PrFile[]; budget: DiffBudget } {
  const skippedAsNoise: string[] = [];
  const candidates: ApiFile[] = [];

  for (const file of apiFiles) {
    // No patch means binary, or a diff GitHub itself refused to render.
    if (!file.patch) {
      skippedAsNoise.push(file.filename);
      continue;
    }
    if (NOISE_PATTERNS.some((re) => re.test(file.filename))) {
      skippedAsNoise.push(file.filename);
      continue;
    }
    candidates.push(file);
  }

  candidates.sort((a, b) => {
    const byPriority = priority(b.filename) - priority(a.filename);
    if (byPriority !== 0) return byPriority;
    return b.additions + b.deletions - (a.additions + a.deletions);
  });

  const files: PrFile[] = [];
  const truncatedFiles: string[] = [];
  const skippedForSize: string[] = [];
  let patchBytes = 0;

  for (const file of candidates) {
    if (files.length >= MAX_FILES || patchBytes >= MAX_PATCH_BYTES) {
      skippedForSize.push(file.filename);
      continue;
    }

    const { patch, truncated } = truncatePatch(file.patch!);
    patchBytes += Buffer.byteLength(patch, "utf8");
    if (truncated) truncatedFiles.push(file.filename);

    files.push({
      path: file.filename,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      patch,
      truncated,
    });
  }

  // Read back in path order so the model sees a coherent tree, not a ranking.
  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    files,
    budget: {
      totalChangedFiles,
      includedFiles: files.length,
      skippedAsNoise,
      skippedForSize,
      truncatedFiles,
      notFetched: Math.max(0, totalChangedFiles - apiFiles.length),
      patchBytes,
    },
  };
}

/* -------------------------------------------------------------------- fetch */

/** `Fixes #12`, `Closes #12`, `resolved: #12` -- where the real "why" lives. */
export function findLinkedIssueNumbers(body: string): number[] {
  const numbers = new Set<number>();

  const closing = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b\s*:?\s*#(\d+)/gi;
  for (const match of body.matchAll(closing)) numbers.add(Number(match[1]));

  if (numbers.size === 0) {
    for (const match of body.matchAll(/(?:^|\s)#(\d+)\b/g)) numbers.add(Number(match[1]));
  }

  return [...numbers].slice(0, 3);
}

interface ApiPr {
  title: string;
  body: string | null;
  state: string;
  merged: boolean;
  additions: number;
  deletions: number;
  changed_files: number;
  html_url: string;
  user: { login: string } | null;
  base: { ref: string };
  head: { ref: string; sha: string };
}

export async function fetchPrBundle(ref: PrRef): Promise<PrBundle> {
  const base = `/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`;
  const pr = await gh<ApiPr>(base);

  // Up to 300 files; past that the budget would discard the tail anyway.
  const apiFiles: ApiFile[] = [];
  for (let page = 1; page <= 3; page++) {
    const batch = await gh<ApiFile[]>(`${base}/files?per_page=100&page=${page}`);
    apiFiles.push(...batch);
    if (batch.length < 100) break;
  }

  const body = pr.body ?? "";
  const linkedIssues: LinkedIssue[] = [];
  for (const number of findLinkedIssueNumbers(body)) {
    try {
      const issue = await gh<{ number: number; title: string; body: string | null; pull_request?: unknown }>(
        `/repos/${ref.owner}/${ref.repo}/issues/${number}`,
      );
      // A #N reference can point at another PR; only issues add context here.
      if (!issue.pull_request) {
        linkedIssues.push({ number: issue.number, title: issue.title, body: (issue.body ?? "").slice(0, 6000) });
      }
    } catch {
      // A referenced issue may live in another repo or be inaccessible: skip it.
    }
  }

  const { files, budget } = budgetDiff(apiFiles, pr.changed_files);

  return {
    ref,
    url: pr.html_url,
    title: pr.title,
    body,
    author: pr.user?.login ?? "unknown",
    state: pr.state,
    merged: pr.merged,
    baseRef: pr.base.ref,
    headRef: pr.head.ref,
    headSha: pr.head.sha,
    additions: pr.additions,
    deletions: pr.deletions,
    linkedIssues,
    files,
    budget,
  };
}
