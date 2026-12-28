/**
 * GitHub URL, repository segment, path, Git ref, release tag, and host allowlist
 * validation helpers shared by both DSH and Antigravity plugins.
 */
/** Default allowed hostnames for `parseGithubUrl`. */
export declare const GITHUB_DEFAULT_ALLOWED_URL_HOSTS: readonly string[];
/** Validate a positive integer parameter with an optional ceiling. */
export declare function assertPositiveInt(value: number, label: string, max?: number): number;
/** Reject blank names, invalid characters, and dot/dot-dot traversal segments. */
export declare function assertSafeRepoSegment(value: string, label: 'owner' | 'repo'): string;
/** Normalize a repository-relative path and reject any "." or ".." traversal segments or control characters. */
export declare function normalizeRepoPath(rawPath: string): string;
/** Validate a release tag name and reject blank values, control characters, or empty/"."/".." path segments. */
export declare function normalizeReleaseTag(rawTag: string): string;
/** Validate a Git ref (branch, tag, or SHA) and reject traversal segments, spaces, control chars, or query/fragment delimiters. */
export declare function normalizeGitRef(rawRef: string, label?: string): string;
/** Percent-encode each slash-separated path or ref segment while preserving `/` separators. */
export declare function encodePathSegments(value: string): string;
/** Normalize a hostname string (lowercase, strip IPv6 brackets and trailing dots). */
export declare function normalizeHostname(hostname: string): string;
/**
 * Validate a configured `allowedUrlHosts` entry and return its normalized hostname.
 * Rejects full URLs (schemes), paths, ports, whitespace, or userinfo so GHE misconfigurations fail fast.
 */
export declare function assertValidAllowedUrlHost(rawHost: string): string;
/** Return true when hostname points to a local loopback interface (localhost, 127.0.0.0/8, ::1). */
export declare function isLoopbackHostname(hostname: string): boolean;
/** Only send Authorization headers over HTTPS, or explicit local loopback URLs for testing. */
export declare function isCredentialSafeUrl(url: URL): boolean;
/**
 * Validate an API `baseUrl` ensuring it uses http(s) and contains no query string,
 * fragment, or embedded credentials (`user:pass@`), which would corrupt path joins or fail in Fetch.
 */
export declare function assertValidBaseUrl(rawBaseUrl: string): URL;
/**
 * Join baseUrl and an API path without stripping any path prefix in baseUrl
 * (e.g. `https://proxy.example/https://api.github.com` stays intact).
 */
export declare function buildApiUrl(baseUrl: string, path: string, params: Readonly<Record<string, string | number>>): URL;
/** Infer the GitHub web origin for fallback HTML links from the configured API baseUrl. */
export declare function inferWebOriginFromBaseUrl(baseUrl: string): string;
/** Parsed fields extracted from a canonical GitHub web URL (e.g. PR, issue, blob, tree, commit, compare, release). */
export interface ParsedGithubUrl {
    readonly kind: 'repo' | 'issue' | 'issue_comments' | 'pr' | 'pr_files' | 'pr_review_comments' | 'commit' | 'commits' | 'compare' | 'file' | 'dir' | 'releases' | 'release';
    readonly owner: string;
    readonly repo: string;
    readonly number?: number;
    readonly path?: string;
    readonly ref?: string;
    readonly tag?: string;
    readonly base?: string;
    readonly head?: string;
    readonly startLine?: number;
    readonly endLine?: number;
}
/** Options for `parseGithubUrl`. */
export interface ParseGithubUrlOptions {
    /** Additional allowed GitHub Enterprise hostnames (exact host match, case-insensitive). */
    readonly allowedHosts?: readonly string[];
}
/** Parse a GitHub repository/resource web URL into normalized tool parameters. */
export declare function parseGithubUrl(rawUrl: string, options?: ParseGithubUrlOptions): ParsedGithubUrl;
/** Classify diff files whose patch should be omitted to protect context budgets. */
export declare function patchSkipReason(filename: string): string | undefined;
