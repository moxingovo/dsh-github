/**
 * Vocabulary for the dsh-github plugin: repository, issue, and code search,
 * repository, issue, and release details, issue comments, directory listings,
 * and file content over the public GitHub REST API.
 */
/** The search scopes the provider supports. */
export type GithubSearchKind = 'repositories' | 'issues' | 'code';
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
