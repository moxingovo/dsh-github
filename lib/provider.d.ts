/**
 * The GitHub REST API provider: repository/issue/code search, repository,
 * issue, pull request, review comments, commits, compare, recursive tree,
 * release details, directory listings, base64/raw file content decoding, and
 * bounded in-memory ETag/304 conditional caching. Anonymous by default; an
 * optional token (literal, tokenFile, tokenEnv, or tokenResolver) unlocks code
 * search and raises the rate limit. Every request refuses redirects, and the
 * token is only ever sent to the configured API host.
 */
import type { GithubCommitDetail, GithubCommitsResult, GithubCompareResult, GithubContentResult, GithubDiffFile, GithubDirResult, GithubFileResult, GithubIssueCommentsResult, GithubIssueDetail, GithubPrDetail, GithubPrFilesResult, GithubPrReviewCommentsResult, GithubReleaseDetail, GithubReleasesResult, GithubRepoDetail, GithubSearchRequest, GithubSearchResult, GithubTreeResult } from './types.ts';
export { GITHUB_ERROR_CODES, GithubError } from './types.ts';
export type { GithubErrorCode } from './types.ts';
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
/** Ceiling for streaming raw file downloads when `/contents` omits base64 (>1 MB). */
export declare const GITHUB_RAW_FILE_MAX_BYTES: number;
/** Ceiling for streaming JSON API response reads (25 MiB). */
export declare const GITHUB_JSON_RESPONSE_MAX_BYTES: number;
/** Ceiling for streaming non-2xx error response body reads (1 MiB). */
export declare const GITHUB_ERROR_BODY_MAX_BYTES: number;
/** Maximum allowed size for a `tokenFile` (4 KiB) to prevent accidental large-file reads. */
export declare const GITHUB_TOKEN_FILE_MAX_BYTES: number;
/** Default allowed hostnames for `parseGithubUrl`. */
export declare const GITHUB_DEFAULT_ALLOWED_URL_HOSTS: readonly string[];
/** Default bounded ETag cache entry ceiling. */
export declare const GITHUB_ETAG_CACHE_MAX_ENTRIES = 100;
/** Default bounded ETag cache total estimated byte ceiling (12 MiB). */
export declare const GITHUB_ETAG_CACHE_MAX_BYTES: number;
/** Slice text to at most maxChars UTF-16 code units without splitting a surrogate pair. */
export declare function safeSlice(text: string, maxChars: number): string;
/** Reject blank names, invalid characters, and dot/dot-dot traversal segments. */
export declare function assertSafeRepoSegment(value: string, label: 'owner' | 'repo'): string;
/** Normalize a repository-relative path and reject any "." or ".." traversal segments or control characters. */
export declare function normalizeRepoPath(rawPath: string): string;
/** Validate a release tag name and reject blank values, control characters, or empty/"."/".." path segments. */
export declare function normalizeReleaseTag(rawTag: string): string;
/** Validate a Git ref (branch, tag, or SHA) and reject traversal segments, spaces, control chars, or query/fragment delimiters. */
export declare function normalizeGitRef(rawRef: string, label?: string): string;
/** Parsed fields extracted from a canonical GitHub web URL (e.g. PR, issue, blob, tree, commit, compare, release). */
export interface ParsedGithubUrl {
    readonly kind: 'repo' | 'issue' | 'pr' | 'pr_files' | 'commit' | 'commits' | 'compare' | 'file' | 'dir' | 'releases' | 'release';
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
/** Return true when hostname points to a local loopback interface (localhost, 127.0.0.0/8, ::1). */
export declare function isLoopbackHostname(hostname: string): boolean;
/** Only send Authorization headers over HTTPS, or explicit local loopback URLs for testing. */
export declare function isCredentialSafeUrl(url: URL): boolean;
/** Options for `parseGithubUrl`. */
export interface ParseGithubUrlOptions {
    /** Additional allowed GitHub Enterprise hostnames (exact host match, case-insensitive). */
    readonly allowedHosts?: readonly string[];
}
/** Parse a GitHub repository/resource web URL into normalized github_get parameters. */
export declare function parseGithubUrl(rawUrl: string, options?: ParseGithubUrlOptions): ParsedGithubUrl;
/** Classify diff files whose patch should be omitted to protect context budgets. */
export declare function patchSkipReason(filename: string): string | undefined;
/** Options for one provider instance. */
export interface GithubApiProviderOptions {
    /** API base URL; defaults to GITHUB_DEFAULT_BASE_URL. Supports reverse proxies with path prefixes. */
    baseUrl?: string;
    /** Optional Bearer token; highest precedence over tokenFile/tokenEnv/tokenResolver. */
    token?: string;
    /**
     * File holding a read-only GitHub token. Re-read asynchronously on every
     * request so rotating the token requires no restart; unreadable files fall through.
     */
    tokenFile?: string;
    /** Environment variable naming the token, read dynamically on every request when token/tokenFile are absent. */
    tokenEnv?: string;
    /** Optional async/sync fallback token resolver checked after token/tokenFile/tokenEnv. */
    tokenResolver?: () => Promise<string | undefined> | string | undefined;
    /** User-Agent header; defaults to GITHUB_DEFAULT_USER_AGENT. */
    userAgent?: string;
    /** Per-request timeout (ms); defaults to GITHUB_DEFAULT_REQUEST_TIMEOUT_MS. */
    requestTimeoutMs?: number;
    /** Bounded in-memory ETag cache max entries (default 100; set 0 to disable). */
    etagCacheMaxEntries?: number;
    /** Bounded in-memory ETag cache total estimated bytes (default 12 MiB). */
    etagCacheMaxBytes?: number;
}
/**
 * Join baseUrl and an API path without stripping any path prefix in baseUrl
 * (e.g. `https://proxy.example/https://api.github.com` stays intact).
 */
export declare function buildApiUrl(baseUrl: string, path: string, params: Readonly<Record<string, string | number>>): URL;
/** Expand a leading `~` or `~/` (or `~\`) segment against the current user's home directory. */
export declare function expandTildePath(filePath: string): string;
/** Infer the GitHub web origin for fallback HTML links from the configured API baseUrl. */
export declare function inferWebOriginFromBaseUrl(baseUrl: string): string;
/** The REST provider with bounded in-memory ETag/304 conditional caching and dynamic token resolution. */
export declare class GithubApiProvider {
    readonly id = "github-api";
    private readonly options;
    private readonly etagCache;
    private readonly etagMaxEntries;
    private readonly etagMaxBytes;
    private etagCurrentBytes;
    constructor(options?: GithubApiProviderOptions);
    /** Always usable: anonymous access needs no credentials. */
    available(): boolean;
    /** Clear all in-memory ETag cache entries (invoked on plugin dispose). */
    clearCache(): void;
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
    /** Fetch one pull request's full metadata (branches, SHAs, diff stats, merge status). */
    pr(request: {
        readonly owner: string;
        readonly repo: string;
        readonly number: number;
    }, signal?: AbortSignal): Promise<GithubPrDetail>;
    /** Fetch one page of changed files & bounded patches for a pull request (optionally filtered by path prefix). */
    prFiles(request: {
        readonly owner: string;
        readonly repo: string;
        readonly number: number;
        readonly page: number;
        readonly perPage: number;
        readonly path?: string;
    }, signal?: AbortSignal): Promise<GithubPrFilesResult>;
    /** Fetch one page of inline code-review comments for a pull request. */
    prReviewComments(request: {
        readonly owner: string;
        readonly repo: string;
        readonly number: number;
        readonly page: number;
        readonly perPage: number;
    }, signal?: AbortSignal): Promise<GithubPrReviewCommentsResult>;
    /** Fetch one page of repository commits (optionally filtered by ref/sha, path, author, since, until). */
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
    /** Fetch one commit's full metadata, diff stats, and bounded file patches. */
    commit(request: {
        readonly owner: string;
        readonly repo: string;
        readonly ref: string;
    }, signal?: AbortSignal): Promise<GithubCommitDetail>;
    /** Compare two Git refs (`base...head`) returning commits and changed files. */
    compare(request: {
        readonly owner: string;
        readonly repo: string;
        readonly base: string;
        readonly head: string;
    }, signal?: AbortSignal): Promise<GithubCompareResult>;
    /** Fetch a recursive repository tree (`/git/trees/{ref}?recursive=1`) with optional path prefix and maxDepth filter. */
    tree(request: {
        readonly owner: string;
        readonly repo: string;
        readonly ref?: string;
        readonly path?: string;
        readonly maxDepth?: number;
    }, signal?: AbortSignal): Promise<GithubTreeResult>;
    /**
     * Fetch one file's decoded text content (returns a directory listing if the path is a directory).
     * For files between 1 MB and 5 MB where `/contents` omits base64 inline data or returns HTTP 403 `too_large`,
     * falls back once to streaming `application/vnd.github.raw+json` with a hard 5 MB guard.
     */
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
     * Resolve the optional Bearer token dynamically: literal `token` >
     * `tokenFile` (expands `~/`, capped at 4 KiB, re-read asynchronously on every
     * request) > `process.env[tokenEnv]` > optional `tokenResolver`.
     */
    private resolveToken;
    /** Fail closed when credentials are configured for a non-loopback plain HTTP baseUrl. */
    private assertCredentialTransport;
    private authFingerprint;
    private etagGet;
    private etagSet;
    /**
     * One GET against the API host. Refuses redirects, supports conditional
     * ETag/304 reuse on `/repos/*` endpoints, and maps HTTP status classes into
     * structured errors carrying the API's message.
     */
    private requestJson;
    private requestJsonWithHeaders;
    /**
     * Stream raw file bytes via `application/vnd.github.raw+json` while strictly
     * refusing redirects and enforcing a live byte ceiling (`maxBytes`).
     */
    private requestRawBytes;
}
/**
 * Map a search endpoint payload into one normalized result page.
 */
export declare function mapSearchData(data: unknown, kind: GithubSearchRequest['kind'], page: number, perPage: number): GithubSearchResult;
/** Map a repository endpoint payload into the normalized detail. */
export declare function mapRepoData(data: unknown): GithubRepoDetail;
/** Map an issue endpoint payload into the normalized detail. */
export declare function mapIssueData(data: unknown): GithubIssueDetail;
/** Map a pull request endpoint payload into the normalized detail. */
export declare function mapPrData(data: unknown): GithubPrDetail;
/** Map an array of GitHub file diff entries while skipping lockfile/minified/binary patches. */
export declare function mapDiffFiles(data: unknown, pathPrefix?: string): GithubDiffFile[];
/** Map a PR files endpoint payload into one normalized page. */
export declare function mapPrFilesData(data: unknown, owner: string, repo: string, number: number, page: number, perPage: number, headers?: Headers, pathPrefix?: string): GithubPrFilesResult;
/** Map a PR inline review comments payload into one normalized page. */
export declare function mapPrReviewCommentsData(data: unknown, owner: string, repo: string, number: number, page: number, perPage: number, headers?: Headers): GithubPrReviewCommentsResult;
/** Map a repository commits list payload into one normalized page. */
export declare function mapCommitsData(data: unknown, owner: string, repo: string, page: number, perPage: number, headers?: Headers, ref?: string, path?: string): GithubCommitsResult;
/** Map a single commit endpoint payload into normalized detail + changed files. */
export declare function mapCommitDetailData(data: unknown): GithubCommitDetail;
/** Map a compare endpoint payload (`base...head`) into normalized summary + commits + files. */
export declare function mapCompareData(data: unknown, owner: string, repo: string, base: string, head: string): GithubCompareResult;
/** Map a recursive Git tree payload with optional path prefix and relative maxDepth filter. */
export declare function mapTreeData(data: unknown, owner: string, repo: string, ref: string, pathPrefix?: string, maxDepth?: number): GithubTreeResult;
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
