/**
 * The four orthogonal model-facing GitHub tools registered in DeepSeek Harness:
 * - `github_search`   — search repositories, issues/PRs, or code
 * - `github_repo`     — repo metadata, recursive tree, dir, file, releases, release
 * - `github_issue_pr` — issue, issue_comments, pr, pr_files, pr_review_comments
 * - `github_git`      — commits, commit, compare
 */
import type { Context } from '@deepseek-ai/cordis';
import { GITHUB_COMMENTS_MAX_CHARS, GITHUB_DIFF_MAX_CHARS, GITHUB_FILE_MAX_CHARS, GITHUB_RELEASES_MAX_CHARS, GITHUB_RELEASE_MAX_CHARS, formatCommitDetailOutput, formatCommitsOutput, formatCompareOutput, formatDirOutput, formatFileOutput, formatIssueCommentsOutput, formatIssueOutput, formatPrFilesOutput, formatPrOutput, formatPrReviewCommentsOutput, formatReleaseOutput, formatReleasesOutput, formatRepoOutput, formatSearchOutput, formatTreeOutput, githubFileOutput, sanitizeUntrustedText, wrapFencedCode } from './formatters.js';
import type { GithubFileOutput, GithubSearchOutput, GithubSearchOutputItem } from './formatters.js';
import { safeSlice } from './http.js';
import type { GithubProviderLike, GithubSearchKind, GithubSearchOrder } from './types.js';
import type { ParseGithubUrlOptions } from './url.js';
export { GITHUB_COMMENTS_MAX_CHARS, GITHUB_DIFF_MAX_CHARS, GITHUB_FILE_MAX_CHARS, GITHUB_RELEASES_MAX_CHARS, GITHUB_RELEASE_MAX_CHARS, formatCommitDetailOutput, formatCommitsOutput, formatCompareOutput, formatDirOutput, formatFileOutput, formatIssueCommentsOutput, formatIssueOutput, formatPrFilesOutput, formatPrOutput, formatPrReviewCommentsOutput, formatReleaseOutput, formatReleasesOutput, formatRepoOutput, formatSearchOutput, formatTreeOutput, githubFileOutput, safeSlice, sanitizeUntrustedText, wrapFencedCode, };
export type { GithubFileOutput, GithubProviderLike, GithubSearchOutput, GithubSearchOutputItem };
/**
 * Re-throw a tool failure so both the DSH 0.3.0+ execution pipeline
 * (`result.error.info = { name, code }` via HarnessError) and the model-facing
 * text (`Error: [CODE] ...`) preserve the structured GithubError code.
 * Guards against future upstream constructor signature drift with a safe fallback.
 */
export declare function rethrowGithubToolError(error: unknown): never;
/** Default page size for one github_search call. */
export declare const GITHUB_SEARCH_DEFAULT_PER_PAGE = 10;
/** Default page size for one github_repo(kind="releases") call. */
export declare const GITHUB_RELEASES_DEFAULT_PER_PAGE = 10;
/** Default page size for paginated PR files / review comments / issue comments / commits calls. */
export declare const GITHUB_LIST_DEFAULT_PER_PAGE = 20;
/** Resource kinds handled by `github_repo`. */
export type GithubRepoKind = 'repo' | 'tree' | 'dir' | 'file' | 'releases' | 'release';
/** Resource kinds handled by `github_issue_pr`. */
export type GithubIssuePrKind = 'issue' | 'issue_comments' | 'pr' | 'pr_files' | 'pr_review_comments';
/** Resource kinds handled by `github_git`. */
export type GithubGitKind = 'commits' | 'commit' | 'compare';
/** All read resource kinds across the three read tools. */
export type GithubReadKind = GithubRepoKind | GithubIssuePrKind | GithubGitKind;
/** Return the canonical tool name owning a given read resource kind. */
export declare function toolNameForKind(kind: GithubReadKind): 'github_repo' | 'github_issue_pr' | 'github_git';
/**
 * Validate `github_search` arguments: a non-blank query, a known scope,
 * optional sort/order, and positive bounded page numbers.
 */
export declare function parseSearchArgs(args: {
    query: string;
    kind?: string;
    page?: number;
    perPage?: number;
    sort?: string;
    order?: string;
}, maxPerPage: number): {
    query: string;
    kind: GithubSearchKind;
    page: number;
    perPage: number;
    sort?: string;
    order?: GithubSearchOrder;
};
export interface ParsedRepoArgs {
    kind: GithubRepoKind;
    owner: string;
    repo: string;
    path?: string;
    ref?: string;
    tag?: string;
    startLine?: number;
    endLine?: number;
    maxDepth?: number;
    page?: number;
    perPage?: number;
}
/** Validate `github_repo` arguments (repo, tree, dir, file, releases, release). */
export declare function parseRepoArgs(args: {
    kind?: string;
    url?: string;
    owner?: string;
    repo?: string;
    path?: string;
    ref?: string;
    tag?: string;
    startLine?: number;
    endLine?: number;
    maxDepth?: number;
    page?: number;
    perPage?: number;
}, urlOptions?: ParseGithubUrlOptions): ParsedRepoArgs;
export interface ParsedIssuePrArgs {
    kind: GithubIssuePrKind;
    owner: string;
    repo: string;
    number: number;
    path?: string;
    page?: number;
    perPage?: number;
}
/** Validate `github_issue_pr` arguments (issue, issue_comments, pr, pr_files, pr_review_comments). */
export declare function parseIssuePrArgs(args: {
    kind?: string;
    url?: string;
    owner?: string;
    repo?: string;
    number?: number;
    path?: string;
    page?: number;
    perPage?: number;
}, urlOptions?: ParseGithubUrlOptions): ParsedIssuePrArgs;
export interface ParsedGitArgs {
    kind: GithubGitKind;
    owner: string;
    repo: string;
    ref?: string;
    path?: string;
    base?: string;
    head?: string;
    author?: string;
    since?: string;
    until?: string;
    page?: number;
    perPage?: number;
}
/** Validate `github_git` arguments (commits, commit, compare). */
export declare function parseGitArgs(args: {
    kind?: string;
    url?: string;
    owner?: string;
    repo?: string;
    ref?: string;
    path?: string;
    base?: string;
    head?: string;
    author?: string;
    since?: string;
    until?: string;
    page?: number;
    perPage?: number;
}, urlOptions?: ParseGithubUrlOptions): ParsedGitArgs;
/** Register the `github_search` tool. */
export declare function applyGithubSearchTool(ctx: Context, service: GithubProviderLike, maxPerPage: number, timeoutMs: number): void;
/** Register the `github_repo` tool (repo, tree, dir, file, releases, release). */
export declare function applyGithubRepoTool(ctx: Context, service: GithubProviderLike, maxChars: number, timeoutMs: number, allowedUrlHosts?: readonly string[]): void;
/** Register the `github_issue_pr` tool (issue, issue_comments, pr, pr_files, pr_review_comments). */
export declare function applyGithubIssuePrTool(ctx: Context, service: GithubProviderLike, timeoutMs: number, allowedUrlHosts?: readonly string[]): void;
/** Register the `github_git` tool (commits, commit, compare). */
export declare function applyGithubGitTool(ctx: Context, service: GithubProviderLike, timeoutMs: number, allowedUrlHosts?: readonly string[]): void;
