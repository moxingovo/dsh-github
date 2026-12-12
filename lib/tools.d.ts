/**
 * The model-facing github_search and github_get tools, bounded at the
 * value/render level for file content, issue comments, and releases.
 */
import type { Context } from '@deepseek-ai/cordis';
import { safeSlice } from './provider.ts';
import type { GithubFileResult, GithubIssueCommentsResult, GithubIssueDetail, GithubProviderLike, GithubReleaseDetail, GithubReleasesResult, GithubRepoDetail, GithubSearchKind } from './types.ts';
export { safeSlice };
/**
 * Re-throw a tool failure so both the DSH 0.3.0+ execution pipeline
 * (`result.error.info = { name, code }` via HarnessError) and the model-facing
 * text (`Error: [CODE] ...`) preserve the structured GithubError code.
 * Non-GithubError values (such as AbortError / signal.reason) propagate intact.
 */
export declare function rethrowGithubToolError(error: unknown): never;
/** Provider surface the tools execute against. */
export type { GithubProviderLike };
/** Default page size for one github_search call. */
export declare const GITHUB_SEARCH_DEFAULT_PER_PAGE = 10;
/** Default cap on the file characters one call returns. */
export declare const GITHUB_FILE_MAX_CHARS = 200000;
/** Default cap on issue comments text one call returns. */
export declare const GITHUB_COMMENTS_MAX_CHARS = 60000;
/** Default page size for one github_get(kind="releases") call. */
export declare const GITHUB_RELEASES_DEFAULT_PER_PAGE = 10;
/** Default cap on release list text one call returns. */
export declare const GITHUB_RELEASES_MAX_CHARS = 60000;
/** Default cap on single release notes text one call returns. */
export declare const GITHUB_RELEASE_MAX_CHARS = 60000;
/** The resource kinds github_get accepts. */
export type GithubGetKind = 'repo' | 'issue' | 'issue_comments' | 'file' | 'dir' | 'releases' | 'release';
/** The bounded file output value. */
export interface GithubFileOutput {
    path: string;
    htmlUrl: string;
    size: number;
    truncated: boolean;
    content: string;
    isBinary?: boolean;
}
/** One search hit as the tool output schema projects it. */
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
}
/** One search page as the tool output schema projects it. */
export interface GithubSearchOutput {
    kind: string;
    totalCount: number;
    page: number;
    perPage: number;
    hasMore: boolean;
    items: readonly GithubSearchOutputItem[];
}
/**
 * Validate github_search arguments: a non-blank query, a known scope, and
 * positive bounded page numbers.
 */
export declare function parseSearchArgs(args: {
    query: string;
    kind?: string;
    page?: number;
    perPage?: number;
}, maxPerPage: number): {
    query: string;
    kind: GithubSearchKind;
    page: number;
    perPage: number;
};
/**
 * Validate github_get arguments: the kind, the owner/repo names, and the
 * kind-specific fields.
 */
export declare function parseGetArgs(args: {
    kind: string;
    owner: string;
    repo: string;
    number?: number;
    path?: string;
    ref?: string;
    tag?: string;
    page?: number;
    perPage?: number;
}): {
    kind: GithubGetKind;
    owner: string;
    repo: string;
    number?: number;
    path?: string;
    ref?: string;
    tag?: string;
    page?: number;
    perPage?: number;
};
/**
 * Bound the file content at the value level, marking any cut.
 */
export declare function githubFileOutput(file: GithubFileResult, maxChars: number): GithubFileOutput;
/** Format one search result page as the model-facing text block. */
export declare function formatSearchOutput(result: GithubSearchOutput): string;
/** Format a repository detail as the model-facing text block. */
export declare function formatRepoOutput(detail: GithubRepoDetail): string;
/** Format an issue detail as the model-facing text block. */
export declare function formatIssueOutput(detail: GithubIssueDetail): string;
/** Format paginated issue comments as the model-facing text block. */
export declare function formatIssueCommentsOutput(result: GithubIssueCommentsResult, maxChars?: number): string;
/** Format a directory listing as the model-facing text block. */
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
}): string;
/** Format the bounded file output as the model-facing text block. */
export declare function formatFileOutput(output: GithubFileOutput): string;
/** Format one page of repository releases as the model-facing text block. */
export declare function formatReleasesOutput(result: GithubReleasesResult, maxChars?: number): string;
/** Format a single release detail as the model-facing text block. */
export declare function formatReleaseOutput(detail: GithubReleaseDetail, maxChars?: number): string;
/**
 * Register the github_search tool.
 */
export declare function applyGithubSearchTool(ctx: Context, service: GithubProviderLike, maxPerPage: number, timeoutMs: number): void;
/**
 * Register the github_get tool.
 */
export declare function applyGithubGetTool(ctx: Context, service: GithubProviderLike, maxChars: number, timeoutMs: number): void;
