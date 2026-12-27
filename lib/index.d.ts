/**
 * dsh-github: one DeepSeek Harness plugin that registers the github_search
 * and github_get tools backed by its self-contained GitHub REST API provider.
 * Anonymous by default; an optional token from the environment unlocks code
 * search and raises the rate limit.
 */
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
export { GithubApiProvider, GITHUB_DEFAULT_ALLOWED_URL_HOSTS, GITHUB_DEFAULT_BASE_URL, GITHUB_DEFAULT_REQUEST_TIMEOUT_MS, GITHUB_DEFAULT_USER_AGENT, GITHUB_ERROR_BODY_MAX_BYTES, GITHUB_ETAG_CACHE_MAX_BYTES, GITHUB_ETAG_CACHE_MAX_ENTRIES, GITHUB_JSON_RESPONSE_MAX_BYTES, GITHUB_PROVIDER_ID, GITHUB_RAW_FILE_MAX_BYTES, GITHUB_SEARCH_MAX_PER_PAGE, GITHUB_SEARCH_RESULT_CAP, GITHUB_TOKEN_FILE_MAX_BYTES, assertSafeRepoSegment, buildApiUrl, expandTildePath, inferWebOriginFromBaseUrl, isCredentialSafeUrl, isLoopbackHostname, mapCommitDetailData, mapCommitsData, mapCompareData, mapContentData, mapDiffFiles, mapFileData, mapIssueCommentsData, mapIssueData, mapPrData, mapPrFilesData, mapPrReviewCommentsData, mapReleaseData, mapReleasesData, mapRepoData, mapSearchData, mapTreeData, normalizeGitRef, normalizeReleaseTag, normalizeRepoPath, parseGithubUrl, patchSkipReason } from './provider.ts';
export type { GithubApiProviderOptions, ParseGithubUrlOptions, ParsedGithubUrl } from './provider.ts';
export { GITHUB_ERROR_CODES, GithubError } from './types.ts';
export type { GithubCommitDetail, GithubCommitSummary, GithubCommitsResult, GithubCompareResult, GithubContentResult, GithubDiffFile, GithubDirEntry, GithubDirResult, GithubErrorCode, GithubFileResult, GithubIssueComment, GithubIssueCommentsResult, GithubIssueDetail, GithubPrDetail, GithubPrFilesResult, GithubPrReviewComment, GithubPrReviewCommentsResult, GithubProviderLike, GithubReleaseAsset, GithubReleaseDetail, GithubReleasesResult, GithubRepoDetail, GithubSearchItem, GithubSearchKind, GithubSearchOrder, GithubSearchRequest, GithubSearchResult, GithubTreeEntry, GithubTreeResult, } from './types.ts';
export { GITHUB_COMMENTS_MAX_CHARS, GITHUB_DIFF_MAX_CHARS, GITHUB_FILE_MAX_CHARS, GITHUB_LIST_DEFAULT_PER_PAGE, GITHUB_RELEASES_DEFAULT_PER_PAGE, GITHUB_RELEASES_MAX_CHARS, GITHUB_RELEASE_MAX_CHARS, GITHUB_SEARCH_DEFAULT_PER_PAGE, applyGithubGetTool, applyGithubSearchTool, formatCommitDetailOutput, formatCommitsOutput, formatCompareOutput, formatDirOutput, formatFileOutput, formatIssueCommentsOutput, formatIssueOutput, formatPrFilesOutput, formatPrOutput, formatPrReviewCommentsOutput, formatReleaseOutput, formatReleasesOutput, formatRepoOutput, formatSearchOutput, formatTreeOutput, githubFileOutput, parseGetArgs, parseSearchArgs, rethrowGithubToolError, safeSlice, } from './tools.ts';
export type { GithubFileOutput, GithubGetKind, GithubSearchOutput, GithubSearchOutputItem, ParsedGetArgs } from './tools.ts';
/** Cordis plugin name used by loader diagnostics. */
export declare const name = "dsh-plugin-github";
/** Services required before the plugin starts. */
export declare const inject: string[];
/** Default cooperative tool-call timeout budget (ms). */
export declare const DEFAULT_GITHUB_TOOL_TIMEOUT_MS = 30000;
/** Environment variable naming the optional GitHub access token. */
export declare const DEFAULT_TOKEN_ENV = "GITHUB_TOKEN";
/** Plugin config; every field is optional with env and constant defaults. */
export interface Config {
    /** API base URL override; defaults to api.github.com. */
    baseUrl?: string;
    /** Optional GitHub Enterprise hostnames allowed by github_get(url=...) in addition to github.com. */
    allowedUrlHosts?: string[];
    /** Literal Bearer token; prefer ctx.credentials, tokenFile, or tokenEnv so no secret enters config files. */
    token?: string;
    /**
     * File holding a read-only GitHub token (supports leading `~/`, max 4 KiB).
     * Re-read asynchronously on every request; unreadable files fall through.
     */
    tokenFile?: string;
    /** Credential reference / environment variable naming the token; defaults to GITHUB_TOKEN. */
    tokenEnv?: string;
    /** User-Agent header. */
    userAgent?: string;
    /** Per-request timeout (ms). */
    requestTimeoutMs?: number;
    /** Page-size ceiling for github_search. */
    searchMaxPerPage?: number;
    /** File character cap for github_get. */
    fileMaxChars?: number;
    /** Cooperative timeout budget (ms) for each tool. */
    timeoutMs?: number;
}
export declare const Config: z<Config>;
/**
 * Register both GitHub tools and the system prompt section against a
 * self-contained REST provider. Registrations are effect-scoped, so they
 * unregister cleanly with the plugin fiber.
 * @param ctx - context whose tools and systemPrompt registries receive the
 *   registrations.
 * @param config - schemastery-defaulted plugin config.
 */
export declare function apply(ctx: Context, config: Config): void;
