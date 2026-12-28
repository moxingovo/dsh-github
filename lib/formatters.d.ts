/**
 * Framework-agnostic formatters and value-level file slicing shared by both
 * DeepSeek Harness (`dsh-github`) and Antigravity (`plugins/github`).
 *
 * Includes:
 * - Bidi/zero-width control character sanitization on untrusted public UGC
 *   (issues, PRs, comments, releases, commits, search results) while leaving
 *   source file contents and code diffs verbatim;
 * - Dynamic backtick fencing to prevent Markdown PR diffs from breaking fences;
 * - Unclosed fence repair when truncating single large UGC entries;
 * - Strict per-item character budgeting across comments, dirs, diffs, trees,
 *   commits, and releases.
 */
import type { GithubCommitDetail, GithubCommitsResult, GithubCompareResult, GithubFileResult, GithubIssueCommentsResult, GithubIssueDetail, GithubPrDetail, GithubPrFilesResult, GithubPrReviewCommentsResult, GithubReleaseDetail, GithubReleasesResult, GithubRepoDetail, GithubTreeResult } from './types.js';
/** Default cap on the file characters one call returns. */
export declare const GITHUB_FILE_MAX_CHARS = 200000;
/** Default cap on issue / PR review comments text one call returns. */
export declare const GITHUB_COMMENTS_MAX_CHARS = 60000;
/** Default cap on release list text one call returns. */
export declare const GITHUB_RELEASES_MAX_CHARS = 60000;
/** Default cap on single release notes text one call returns. */
export declare const GITHUB_RELEASE_MAX_CHARS = 60000;
/** Default cap on issue, dir, repo, PR detail / files / commits / compare / tree text one call returns. */
export declare const GITHUB_DIFF_MAX_CHARS = 60000;
/** The bounded file output value. */
export interface GithubFileOutput {
    path: string;
    htmlUrl: string;
    size: number;
    truncated: boolean;
    content: string;
    isBinary?: boolean;
    startLine?: number;
    endLine?: number;
    totalLines?: number;
}
/** One search hit as projected by both tool surfaces. */
export interface GithubSearchOutputItem {
    kind: string;
    number?: number;
    htmlUrl: string;
    title: string;
    description: string;
    author: string;
    state: string;
    stars: number;
    comments: number;
    createdAt: string;
    repository?: string;
}
/** One search page as projected by both tool surfaces. */
export interface GithubSearchOutput {
    kind: string;
    totalCount: number;
    page: number;
    perPage: number;
    hasMore: boolean;
    items: readonly GithubSearchOutputItem[];
}
/** Sanitize untrusted external GitHub user-authored text without altering source code files. */
export declare function sanitizeUntrustedText(text: string): string;
/** Wrap text in a backtick code fence longer than any backtick run inside the content. */
export declare function wrapFencedCode(content: string, lang: string): string;
/**
 * Bound the file content at the value level, supporting optional 1-based
 * `[startLine, endLine]` slicing (ignoring a trailing newline sentinel so line
 * counts match GitHub web & `wc -l`) and marking any character truncation.
 */
export declare function githubFileOutput(file: GithubFileResult, maxChars: number, startLine?: number, endLine?: number): GithubFileOutput;
/** Format one search result page as the model-facing text block. */
export declare function formatSearchOutput(result: GithubSearchOutput): string;
/** Format a repository detail as the model-facing text block. */
export declare function formatRepoOutput(detail: GithubRepoDetail, maxChars?: number): string;
/** Format an issue detail as the model-facing text block with strict character budget. */
export declare function formatIssueOutput(detail: GithubIssueDetail, maxChars?: number): string;
/** Format paginated issue comments with per-item character budgeting and code-fence safety. */
export declare function formatIssueCommentsOutput(result: GithubIssueCommentsResult, maxChars?: number): string;
/** Format a directory listing as the model-facing text block with strict character budget. */
export declare function formatDirOutput(dir: {
    readonly path: string;
    readonly htmlUrl: string;
    readonly entries: readonly {
        readonly name: string;
        readonly path: string;
        readonly type: string;
        readonly size: number;
        readonly htmlUrl: string;
    }[];
}, maxChars?: number): string;
/** Format the bounded file output as the model-facing text block. */
export declare function formatFileOutput(output: GithubFileOutput): string;
/** Format a pull request detail as the model-facing text block. */
export declare function formatPrOutput(detail: GithubPrDetail, maxChars?: number): string;
/** Format paginated pull request files & bounded patches (preserving pagination hints on empty filtered pages). */
export declare function formatPrFilesOutput(result: GithubPrFilesResult, maxChars?: number): string;
/** Format paginated pull request inline review comments with per-item budgeting and dynamic diff fencing. */
export declare function formatPrReviewCommentsOutput(result: GithubPrReviewCommentsResult, maxChars?: number): string;
/** Format paginated commit history with per-item character budgeting. */
export declare function formatCommitsOutput(result: GithubCommitsResult, maxChars?: number): string;
/** Format a single commit's detail and changed files. */
export declare function formatCommitDetailOutput(detail: GithubCommitDetail, maxChars?: number): string;
/** Format a branch/tag comparison (`base...head`). */
export declare function formatCompareOutput(result: GithubCompareResult, maxChars?: number): string;
/** Format a recursive Git tree listing with strict character budget and GitHub-truncation guidance. */
export declare function formatTreeOutput(result: GithubTreeResult, maxChars?: number): string;
/** Format one page of repository releases as the model-facing text block. */
export declare function formatReleasesOutput(result: GithubReleasesResult, maxChars?: number): string;
/** Format a single release detail as the model-facing text block. */
export declare function formatReleaseOutput(detail: GithubReleaseDetail, maxChars?: number): string;
