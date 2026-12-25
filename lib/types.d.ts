/**
 * Vocabulary for the dsh-github plugin: repository, issue, and code search,
 * repository, issue, and release details, issue comments, directory listings,
 * and file content over the public GitHub REST API.
 */
/** The search scopes the provider supports. */
export type GithubSearchKind = 'repositories' | 'issues' | 'code';
/** Supported search result ordering directions. */
export type GithubSearchOrder = 'desc' | 'asc';
/** One search request. */
export interface GithubSearchRequest {
    /** Search query, forwarded verbatim (GitHub search syntax supported). */
    readonly query: string;
    /** The scope to search. */
    readonly kind: GithubSearchKind;
    /** 1-based result page. */
    readonly page: number;
    /** Results per page (the provider ceiling is 100, the API maximum). */
    readonly perPage: number;
    /** Optional sort field supported by GitHub Search API (e.g. stars, updated, comments, created). */
    readonly sort?: string;
    /** Optional sort direction: desc (default) or asc. */
    readonly order?: GithubSearchOrder;
}
/** One search hit, normalized across repositories, issues, and code. */
export interface GithubSearchItem {
    readonly kind: 'repository' | 'issue' | 'code';
    /** Issue or PR number (issues only). */
    readonly number?: number;
    /** Canonical URL. */
    readonly htmlUrl: string;
    /** Repository full name, issue title, or repo:path for code hits. */
    readonly title: string;
    /** Repository description, issue body opening, or code fragment. */
    readonly description: string;
    /** Owner login, or the issue author login. */
    readonly author: string;
    readonly state: '' | 'open' | 'closed';
    /** Star count (repositories only). */
    readonly stars: number;
    /** Comment count (issues only). */
    readonly comments: number;
    /** ISO-8601 creation instant. */
    readonly createdAt: string;
    /** Owning repository full name (code search hits). */
    readonly repository?: string;
}
/** Normalized search outcome. */
export interface GithubSearchResult {
    readonly kind: GithubSearchKind;
    readonly totalCount: number;
    readonly page: number;
    readonly perPage: number;
    readonly hasMore: boolean;
    readonly items: readonly GithubSearchItem[];
}
/** One repository's full metadata. */
export interface GithubRepoDetail {
    readonly fullName: string;
    readonly htmlUrl: string;
    readonly description: string;
    readonly stars: number;
    readonly forks: number;
    readonly openIssues: number;
    readonly language: string;
    readonly license: string;
    readonly topics: readonly string[];
    readonly homepage: string;
    readonly defaultBranch: string;
    readonly archived: boolean;
    readonly createdAt: string;
    readonly pushedAt: string;
}
/** One issue or pull request's full detail. */
export interface GithubIssueDetail {
    readonly number: number;
    readonly title: string;
    readonly body: string;
    readonly state: string;
    readonly author: string;
    readonly labels: readonly string[];
    readonly comments: number;
    readonly htmlUrl: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly pullRequest: boolean;
}
/** One comment under an issue or pull request. */
export interface GithubIssueComment {
    readonly id: number;
    readonly author: string;
    readonly body: string;
    readonly htmlUrl: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly reactionsTotal: number;
}
/** One page of comments under an issue or pull request. */
export interface GithubIssueCommentsResult {
    readonly owner: string;
    readonly repo: string;
    readonly number: number;
    readonly page: number;
    readonly perPage: number;
    readonly hasMore: boolean;
    readonly items: readonly GithubIssueComment[];
}
/** One file's decoded text content. */
export interface GithubFileResult {
    readonly path: string;
    readonly htmlUrl: string;
    readonly size: number;
    readonly content: string;
    readonly isBinary?: boolean;
}
/** One entry inside a repository directory listing. */
export interface GithubDirEntry {
    readonly name: string;
    readonly path: string;
    readonly type: 'file' | 'dir' | 'symlink' | 'submodule';
    readonly size: number;
    readonly htmlUrl: string;
}
/** A directory listing returned by the contents endpoint. */
export interface GithubDirResult {
    readonly path: string;
    readonly htmlUrl: string;
    readonly entries: readonly GithubDirEntry[];
}
/** One downloadable asset attached to a GitHub release. */
export interface GithubReleaseAsset {
    readonly name: string;
    readonly size: number;
    readonly downloadCount: number;
    readonly downloadUrl: string;
}
/** One GitHub release (used in both release listings and single-release detail). */
export interface GithubReleaseDetail {
    readonly id: number;
    readonly tagName: string;
    readonly name: string;
    readonly body: string;
    readonly draft: boolean;
    readonly prerelease: boolean;
    readonly author: string;
    readonly htmlUrl: string;
    readonly createdAt: string;
    readonly publishedAt: string;
    readonly assets: readonly GithubReleaseAsset[];
}
/** One page of releases under a repository. */
export interface GithubReleasesResult {
    readonly owner: string;
    readonly repo: string;
    readonly page: number;
    readonly perPage: number;
    readonly hasMore: boolean;
    readonly items: readonly GithubReleaseDetail[];
}
/** One pull request's full metadata. */
export interface GithubPrDetail {
    readonly number: number;
    readonly title: string;
    readonly body: string;
    readonly state: string;
    readonly draft: boolean;
    readonly merged: boolean;
    readonly mergeableState: string;
    readonly author: string;
    readonly baseRef: string;
    readonly baseSha: string;
    readonly headRef: string;
    readonly headSha: string;
    readonly additions: number;
    readonly deletions: number;
    readonly changedFiles: number;
    readonly commits: number;
    readonly comments: number;
    readonly reviewComments: number;
    readonly labels: readonly string[];
    readonly htmlUrl: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly mergedAt: string;
}
/** One changed file entry shared by PR files, single commits, and branch/tag comparisons. */
export interface GithubDiffFile {
    readonly filename: string;
    readonly status: string;
    readonly additions: number;
    readonly deletions: number;
    readonly changes: number;
    readonly previousFilename?: string;
    readonly patch?: string;
    readonly patchOmittedReason?: string;
}
/** One page of changed files under a pull request. */
export interface GithubPrFilesResult {
    readonly owner: string;
    readonly repo: string;
    readonly number: number;
    readonly page: number;
    readonly perPage: number;
    readonly hasMore: boolean;
    readonly items: readonly GithubDiffFile[];
}
/** One inline pull request code-review comment. */
export interface GithubPrReviewComment {
    readonly id: number;
    readonly author: string;
    readonly body: string;
    readonly path: string;
    readonly line?: number;
    readonly originalLine?: number;
    readonly side?: string;
    readonly commitId: string;
    readonly inReplyToId?: number;
    readonly diffHunk: string;
    readonly htmlUrl: string;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly reactionsTotal: number;
}
/** One page of inline code-review comments under a pull request. */
export interface GithubPrReviewCommentsResult {
    readonly owner: string;
    readonly repo: string;
    readonly number: number;
    readonly page: number;
    readonly perPage: number;
    readonly hasMore: boolean;
    readonly items: readonly GithubPrReviewComment[];
}
/** Compact summary of one Git commit. */
export interface GithubCommitSummary {
    readonly sha: string;
    readonly message: string;
    readonly author: string;
    readonly authorDate: string;
    readonly htmlUrl: string;
}
/** One page of repository commits. */
export interface GithubCommitsResult {
    readonly owner: string;
    readonly repo: string;
    readonly ref?: string;
    readonly path?: string;
    readonly page: number;
    readonly perPage: number;
    readonly hasMore: boolean;
    readonly items: readonly GithubCommitSummary[];
}
/** Full detail of one Git commit including changed files and bounded patches. */
export interface GithubCommitDetail {
    readonly sha: string;
    readonly message: string;
    readonly author: string;
    readonly authorDate: string;
    readonly htmlUrl: string;
    readonly parents: readonly string[];
    readonly additions: number;
    readonly deletions: number;
    readonly total: number;
    readonly files: readonly GithubDiffFile[];
}
/** Comparison between two Git refs (base...head). */
export interface GithubCompareResult {
    readonly owner: string;
    readonly repo: string;
    readonly base: string;
    readonly head: string;
    readonly status: string;
    readonly aheadBy: number;
    readonly behindBy: number;
    readonly totalCommits: number;
    readonly htmlUrl: string;
    readonly commits: readonly GithubCommitSummary[];
    readonly files: readonly GithubDiffFile[];
}
/** One entry in a recursive Git tree listing. */
export interface GithubTreeEntry {
    readonly path: string;
    readonly type: 'blob' | 'tree' | 'commit';
    readonly size: number;
    readonly sha: string;
}
/** Recursive repository tree listing (optionally filtered by path prefix and depth). */
export interface GithubTreeResult {
    readonly owner: string;
    readonly repo: string;
    readonly ref: string;
    readonly sha: string;
    readonly truncated: boolean;
    readonly htmlUrl: string;
    readonly entries: readonly GithubTreeEntry[];
}
/** Discriminated contents outcome: either a file or a directory. */
export type GithubContentResult = ({
    readonly entryType: 'file';
} & GithubFileResult) | ({
    readonly entryType: 'dir';
} & GithubDirResult);
/**
 * The provider surface the tools execute against (the plugin's own
 * provider implements it; kept narrow so consumers see one contract).
 */
export interface GithubProviderLike {
    search(request: GithubSearchRequest, signal?: AbortSignal): Promise<GithubSearchResult>;
    repo(request: {
        readonly owner: string;
        readonly repo: string;
    }, signal?: AbortSignal): Promise<GithubRepoDetail>;
    issue(request: {
        readonly owner: string;
        readonly repo: string;
        readonly number: number;
    }, signal?: AbortSignal): Promise<GithubIssueDetail>;
    issueComments(request: {
        readonly owner: string;
        readonly repo: string;
        readonly number: number;
        readonly page: number;
        readonly perPage: number;
    }, signal?: AbortSignal): Promise<GithubIssueCommentsResult>;
    pr(request: {
        readonly owner: string;
        readonly repo: string;
        readonly number: number;
    }, signal?: AbortSignal): Promise<GithubPrDetail>;
    prFiles(request: {
        readonly owner: string;
        readonly repo: string;
        readonly number: number;
        readonly page: number;
        readonly perPage: number;
        readonly path?: string;
    }, signal?: AbortSignal): Promise<GithubPrFilesResult>;
    prReviewComments(request: {
        readonly owner: string;
        readonly repo: string;
        readonly number: number;
        readonly page: number;
        readonly perPage: number;
    }, signal?: AbortSignal): Promise<GithubPrReviewCommentsResult>;
    commits(request: {
        readonly owner: string;
        readonly repo: string;
        readonly ref?: string;
        readonly path?: string;
        readonly author?: string;
        readonly since?: string;
        readonly until?: string;
        readonly page: number;
        readonly perPage: number;
    }, signal?: AbortSignal): Promise<GithubCommitsResult>;
    commit(request: {
        readonly owner: string;
        readonly repo: string;
        readonly ref: string;
    }, signal?: AbortSignal): Promise<GithubCommitDetail>;
    compare(request: {
        readonly owner: string;
        readonly repo: string;
        readonly base: string;
        readonly head: string;
    }, signal?: AbortSignal): Promise<GithubCompareResult>;
    tree(request: {
        readonly owner: string;
        readonly repo: string;
        readonly ref?: string;
        readonly path?: string;
        readonly maxDepth?: number;
    }, signal?: AbortSignal): Promise<GithubTreeResult>;
    file(request: {
        readonly owner: string;
        readonly repo: string;
        readonly path: string;
        readonly ref?: string;
    }, signal?: AbortSignal): Promise<GithubContentResult>;
    dir(request: {
        readonly owner: string;
        readonly repo: string;
        readonly path: string;
        readonly ref?: string;
    }, signal?: AbortSignal): Promise<GithubDirResult>;
    releases(request: {
        readonly owner: string;
        readonly repo: string;
        readonly page: number;
        readonly perPage: number;
    }, signal?: AbortSignal): Promise<GithubReleasesResult>;
    release(request: {
        readonly owner: string;
        readonly repo: string;
        readonly tag?: string;
    }, signal?: AbortSignal): Promise<GithubReleaseDetail>;
}
/** Complete machine-routable error code vocabulary emitted by this plugin. */
export declare const GITHUB_ERROR_CODES: readonly ["GITHUB_API_ERROR", "GITHUB_BAD_REQUEST", "GITHUB_BAD_RESPONSE", "GITHUB_FILE_TOO_LARGE", "GITHUB_FORBIDDEN", "GITHUB_NOT_FOUND", "GITHUB_RATE_LIMITED", "GITHUB_REDIRECT_REFUSED", "GITHUB_REQUEST_FAILED", "GITHUB_TLS_UNTRUSTED", "GITHUB_UNAUTHORIZED"];
/** Union of all structured error codes emitted by `GithubError`. */
export type GithubErrorCode = (typeof GITHUB_ERROR_CODES)[number];
/**
 * Typed plugin error with a machine-routable error code union and chained cause.
 */
export declare class GithubError extends Error {
    /** Machine-routable error code. */
    readonly code: GithubErrorCode;
    /** The HTTP status the API answered with, when one applied. */
    readonly statusCode?: number;
    constructor(message: string, code: GithubErrorCode, options?: {
        cause?: unknown;
        statusCode?: number;
    });
}
