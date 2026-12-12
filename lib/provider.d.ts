/**
 * The GitHub REST API provider: repository/issue/code search, repository,
 * issue, and release details, issue comments, directory listings, and base64
 * file content decoding. Anonymous by default; an optional token unlocks code
 * search and raises the rate limit. Every request refuses redirects, and the
 * token is only ever sent to the configured API host.
 */
import type { GithubContentResult, GithubDirResult, GithubFileResult, GithubIssueCommentsResult, GithubIssueDetail, GithubReleaseDetail, GithubReleasesResult, GithubRepoDetail, GithubSearchRequest, GithubSearchResult } from './types.ts';
/** Provider registry id for the REST API implementation. */
export declare const GITHUB_PROVIDER_ID = "github-api";
/** Default API base URL. */
export declare const GITHUB_DEFAULT_BASE_URL = "https://api.github.com";
/** Default User-Agent header (GitHub requires one). */
export declare const GITHUB_DEFAULT_USER_AGENT = "dsh-github";
/** Default per-request timeout (ms). */
export declare const GITHUB_DEFAULT_REQUEST_TIMEOUT_MS = 30000;
/** The search endpoints' hard ceiling on page size (the API maximum). */
export declare const GITHUB_SEARCH_MAX_PER_PAGE = 100;
/** GitHub Search API returns at most the first 1000 results for any query. */
export declare const GITHUB_SEARCH_RESULT_CAP = 1000;
/** Slice text to at most maxChars UTF-16 code units without splitting a surrogate pair. */
export declare function safeSlice(text: string, maxChars: number): string;
/** Reject blank names, invalid characters, and dot/dot-dot traversal segments. */
export declare function assertSafeRepoSegment(value: string, label: 'owner' | 'repo'): string;
/** Normalize a repository-relative path and reject any "." or ".." traversal segments. */
export declare function normalizeRepoPath(rawPath: string): string;
/** Validate a release tag name and reject blank values or empty/"."/".." path segments. */
export declare function normalizeReleaseTag(rawTag: string): string;
/** Options for one provider instance. */
export interface GithubApiProviderOptions {
    /** API base URL; defaults to GITHUB_DEFAULT_BASE_URL. Supports reverse proxies with path prefixes. */
    baseUrl?: string;
    /** Optional Bearer token; resolved by the plugin from the environment. */
    token?: string;
    /** User-Agent header; defaults to GITHUB_DEFAULT_USER_AGENT. */
    userAgent?: string;
    /** Per-request timeout (ms); defaults to GITHUB_DEFAULT_REQUEST_TIMEOUT_MS. */
    requestTimeoutMs?: number;
}
/**
 * Join baseUrl and an API path without stripping any path prefix in baseUrl
 * (e.g. `https://proxy.example/https://api.github.com` stays intact).
 */
export declare function buildApiUrl(baseUrl: string, path: string, params: Readonly<Record<string, string | number>>): URL;
/** The REST provider. Stateless beyond its options. */
export declare class GithubApiProvider {
    readonly id = "github-api";
    private readonly options;
    constructor(options?: GithubApiProviderOptions);
    /** Always usable: anonymous access needs no credentials. */
    available(): boolean;
    /** Search repositories, issues, or code. */
    search(request: GithubSearchRequest, signal?: AbortSignal): Promise<GithubSearchResult>;
    /** Fetch one repository's metadata. */
    repo(request: {
        readonly owner: string;
        readonly repo: string;
    }, signal?: AbortSignal): Promise<GithubRepoDetail>;
    /** Fetch one issue or pull request. */
    issue(request: {
        readonly owner: string;
        readonly repo: string;
        readonly number: number;
    }, signal?: AbortSignal): Promise<GithubIssueDetail>;
    /** Fetch one page of comments under an issue or pull request. */
    issueComments(request: {
        readonly owner: string;
        readonly repo: string;
        readonly number: number;
        readonly page: number;
        readonly perPage: number;
    }, signal?: AbortSignal): Promise<GithubIssueCommentsResult>;
    /** Fetch one file's decoded text content (returns a directory listing if the path is a directory). */
    file(request: {
        readonly owner: string;
        readonly repo: string;
        readonly path: string;
        readonly ref?: string;
    }, signal?: AbortSignal): Promise<GithubContentResult>;
    /** Fetch one directory listing. */
    dir(request: {
        readonly owner: string;
        readonly repo: string;
        readonly path: string;
        readonly ref?: string;
    }, signal?: AbortSignal): Promise<GithubDirResult>;
    /** Fetch one page of repository releases (newest first, including pre-releases). */
    releases(request: {
        readonly owner: string;
        readonly repo: string;
        readonly page: number;
        readonly perPage: number;
    }, signal?: AbortSignal): Promise<GithubReleasesResult>;
    /** Fetch one release by tag name, or the latest non-prerelease release when tag is omitted. */
    release(request: {
        readonly owner: string;
        readonly repo: string;
        readonly tag?: string;
    }, signal?: AbortSignal): Promise<GithubReleaseDetail>;
    /**
     * One GET against the API host. Refuses any redirect and maps HTTP
     * status classes into structured errors carrying the API's message.
     */
    private requestJson;
    private requestJsonWithHeaders;
}
/**
 * Map a search endpoint payload into one normalized result page.
 */
export declare function mapSearchData(data: unknown, kind: GithubSearchRequest['kind'], page: number, perPage: number): GithubSearchResult;
/** Map a repository endpoint payload into the normalized detail. */
export declare function mapRepoData(data: unknown): GithubRepoDetail;
/** Map an issue endpoint payload into the normalized detail. */
export declare function mapIssueData(data: unknown): GithubIssueDetail;
/** Map an issue comments endpoint payload into one normalized page. */
export declare function mapIssueCommentsData(data: unknown, owner: string, repo: string, number: number, page: number, perPage: number, headers?: Headers): GithubIssueCommentsResult;
/** Map a single release endpoint payload into the normalized detail. */
export declare function mapReleaseData(data: unknown): GithubReleaseDetail;
/** Map a releases list endpoint payload into one normalized page. */
export declare function mapReleasesData(data: unknown, owner: string, repo: string, page: number, perPage: number, headers?: Headers): GithubReleasesResult;
/**
 * Map a contents endpoint payload into either a directory listing (when the API
 * returns an array) or decoded file text.
 * @throws GithubError GITHUB_FILE_TOO_LARGE when the API omits file content.
 */
export declare function mapContentData(data: unknown, owner: string, repo: string, requestedPath: string, ref?: string): GithubContentResult;
/**
 * Map a contents endpoint file payload into decoded text.
 * @throws GithubError GITHUB_FILE_TOO_LARGE when the API omits the content.
 */
export declare function mapFileData(data: unknown, owner: string, repo: string, ref?: string): GithubFileResult;
