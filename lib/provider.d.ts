/**
 * The GitHub REST API provider: repository/issue/code search, repository,
 * issue, pull request, review comments, commits, compare, recursive tree,
 * release details, directory listings, base64/raw file content decoding, and
 * bounded in-memory ETag/304 conditional caching. Anonymous by default; an
 * optional token (literal, tokenFile, tokenEnv, or tokenResolver) unlocks code
 * search and raises the rate limit. Every request refuses redirects, and the
 * token is only ever sent to the configured API host.
 */
import type { GithubCommitDetail, GithubCommitsResult, GithubCompareResult, GithubContentResult, GithubDirResult, GithubIssueCommentsResult, GithubIssueDetail, GithubPrDetail, GithubPrFilesResult, GithubPrReviewCommentsResult, GithubReleaseDetail, GithubReleasesResult, GithubRepoDetail, GithubSearchRequest, GithubSearchResult, GithubTreeResult } from './types.js';
export { GITHUB_ERROR_CODES, GithubError } from './types.js';
export type { GithubErrorCode } from './types.js';
export { GITHUB_DEFAULT_BASE_URL, GITHUB_DEFAULT_REQUEST_TIMEOUT_MS, GITHUB_DEFAULT_USER_AGENT, GITHUB_ERROR_BODY_MAX_BYTES, GITHUB_ETAG_CACHE_MAX_BYTES, GITHUB_ETAG_CACHE_MAX_ENTRIES, GITHUB_JSON_RESPONSE_MAX_BYTES, GITHUB_MAX_TIMEOUT_MS, GITHUB_RAW_FILE_MAX_BYTES, GITHUB_TOKEN_FILE_MAX_BYTES, causeCode, clampTimeoutMs, decodeTextBytes, expandTildePath, safeSlice, } from './http.js';
export { GITHUB_SEARCH_MAX_PER_PAGE, GITHUB_SEARCH_RESULT_CAP, mapCommitDetailData, mapCommitsData, mapCompareData, mapContentData, mapDiffFiles, mapFileData, mapIssueCommentsData, mapIssueData, mapPrData, mapPrFilesData, mapPrReviewCommentsData, mapReleaseData, mapReleasesData, mapRepoData, mapSearchData, mapTreeData, } from './mappers.js';
export { GITHUB_DEFAULT_ALLOWED_URL_HOSTS, assertSafeRepoSegment, assertValidAllowedUrlHost, assertValidBaseUrl, buildApiUrl, encodePathSegments, inferWebOriginFromBaseUrl, isCredentialSafeUrl, isLoopbackHostname, normalizeGitRef, normalizeHostname, normalizeReleaseTag, normalizeRepoPath, parseGithubUrl, patchSkipReason, } from './url.js';
export type { ParseGithubUrlOptions, ParsedGithubUrl } from './url.js';
/** Provider registry id for the REST API implementation. */
export declare const GITHUB_PROVIDER_ID = "github-api";
/** Options for one provider instance. */
export interface GithubApiProviderOptions {
    /** API base URL; defaults to GITHUB_DEFAULT_BASE_URL. Supports reverse proxies with path prefixes. */
    baseUrl?: string;
    /** Optional Bearer token; highest precedence over tokenFile/tokenEnv/tokenResolver. */
    token?: string;
    /**
     * File holding a read-only GitHub token. Re-read asynchronously on every
     * request so rotating the token requires no restart. Missing files (`ENOENT`)
     * fall through; non-regular files, permission errors, oversized (>4 KiB), or
     * malformed tokens fail closed with `GITHUB_BAD_REQUEST`.
     */
    tokenFile?: string;
    /** Environment variable naming the token, read dynamically on every request when token/tokenFile are absent. */
    tokenEnv?: string;
    /** Optional async/sync fallback token resolver checked after token/tokenFile/tokenEnv. */
    tokenResolver?: (signal?: AbortSignal) => Promise<string | {
        readonly token: string;
        readonly source?: string;
    } | undefined> | string | {
        readonly token: string;
        readonly source?: string;
    } | undefined;
    /** User-Agent header; defaults to GITHUB_DEFAULT_USER_AGENT. */
    userAgent?: string;
    /** Per-operation timeout (ms); defaults to GITHUB_DEFAULT_REQUEST_TIMEOUT_MS. */
    requestTimeoutMs?: number;
    /** Bounded in-memory ETag cache max entries (default 100; set 0 to disable). */
    etagCacheMaxEntries?: number;
    /** Bounded in-memory ETag cache total estimated bytes (default 12 MiB). */
    etagCacheMaxBytes?: number;
}
/** The REST provider with bounded in-memory ETag/304 conditional caching and dynamic token resolution. */
export declare class GithubApiProvider {
    readonly id = "github-api";
    private readonly options;
    private readonly etagCache;
    constructor(options?: GithubApiProviderOptions);
    /** Always usable: anonymous access needs no credentials. */
    available(): boolean;
    /** Clear all in-memory ETag cache entries (invoked on plugin dispose). */
    clearCache(): void;
    private apiBaseUrl;
    private webOrigin;
    private operationTimeoutMs;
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
     * falls back once to streaming `application/vnd.github.raw+json` with a shared operation timeout budget
     * and early binary abort.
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
     * `tokenFile` (expands `~/`, capped at 4 KiB, regular files only, re-read
     * asynchronously on every request) > `process.env[tokenEnv]` > optional `tokenResolver`.
     */
    private resolveToken;
    /** Fail closed when credentials are configured for a non-loopback plain HTTP baseUrl. */
    private assertCredentialTransport;
    private requestJson;
    private requestJsonWithHeaders;
    /**
     * Stream raw file bytes via `application/vnd.github.raw+json` while strictly
     * refusing redirects, enforcing a live byte ceiling (`maxBytes`), and aborting
     * early on binary payloads.
     */
    private requestRawFile;
}
