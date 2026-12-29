/**
 * dsh-github: one DeepSeek Harness plugin that registers four orthogonal
 * read-only GitHub tools (`github_search`, `github_repo`, `github_issue_pr`,
 * `github_git`) backed by its self-contained GitHub REST API provider.
 * Anonymous by default; an optional token unlocks code search and raises the
 * rate limit.
 */
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
export { GithubApiProvider, GITHUB_DEFAULT_ALLOWED_URL_HOSTS, GITHUB_DEFAULT_BASE_URL, GITHUB_DEFAULT_REQUEST_TIMEOUT_MS, GITHUB_DEFAULT_USER_AGENT, GITHUB_ERROR_BODY_MAX_BYTES, GITHUB_ETAG_CACHE_MAX_BYTES, GITHUB_ETAG_CACHE_MAX_ENTRIES, GITHUB_JSON_RESPONSE_MAX_BYTES, GITHUB_MAX_TIMEOUT_MS, GITHUB_PROVIDER_ID, GITHUB_RAW_FILE_MAX_BYTES, GITHUB_SEARCH_MAX_PER_PAGE, GITHUB_SEARCH_RESULT_CAP, GITHUB_TOKEN_FILE_MAX_BYTES, assertSafeRepoSegment, assertValidAllowedUrlHost, assertValidBaseUrl, buildApiUrl, causeCode, clampTimeoutMs, decodeTextBytes, encodePathSegments, expandTildePath, inferWebOriginFromBaseUrl, isCredentialSafeUrl, isLoopbackHostname, mapCommitDetailData, mapCommitsData, mapCompareData, mapContentData, mapDiffFiles, mapFileData, mapIssueCommentsData, mapIssueData, mapPrData, mapPrFilesData, mapPrReviewCommentsData, mapReleaseData, mapReleasesData, mapRepoData, mapSearchData, mapTreeData, normalizeGitRef, normalizeHostname, normalizeReleaseTag, normalizeRepoPath, parseGithubUrl, patchSkipReason, } from './provider.js';
export type { GithubApiProviderOptions, ParseGithubUrlOptions, ParsedGithubUrl } from './provider.js';
export { GITHUB_ERROR_CODES, GithubError } from './types.js';
export type { GithubCommitDetail, GithubCommitSummary, GithubCommitsResult, GithubCompareResult, GithubContentResult, GithubDiffFile, GithubDirEntry, GithubDirResult, GithubErrorCode, GithubFileResult, GithubIssueComment, GithubIssueCommentsResult, GithubIssueDetail, GithubPrDetail, GithubPrFilesResult, GithubPrReviewComment, GithubPrReviewCommentsResult, GithubProviderLike, GithubReleaseAsset, GithubReleaseDetail, GithubReleasesResult, GithubRepoDetail, GithubSearchItem, GithubSearchKind, GithubSearchOrder, GithubSearchRequest, GithubSearchResult, GithubTreeEntry, GithubTreeResult, } from './types.js';
export { GITHUB_COMMENTS_MAX_CHARS, GITHUB_DIFF_MAX_CHARS, GITHUB_FILE_MAX_CHARS, GITHUB_LIST_DEFAULT_PER_PAGE, GITHUB_RELEASES_DEFAULT_PER_PAGE, GITHUB_RELEASES_MAX_CHARS, GITHUB_RELEASE_MAX_CHARS, GITHUB_SEARCH_DEFAULT_PER_PAGE, applyGithubGitTool, applyGithubIssuePrTool, applyGithubRepoTool, applyGithubSearchTool, formatCommitDetailOutput, formatCommitsOutput, formatCompareOutput, formatDirOutput, formatFileOutput, formatIssueCommentsOutput, formatIssueOutput, formatPrFilesOutput, formatPrOutput, formatPrReviewCommentsOutput, formatReleaseOutput, formatReleasesOutput, formatRepoOutput, formatSearchOutput, formatTreeOutput, githubFileOutput, parseGitArgs, parseIssuePrArgs, parseRepoArgs, parseSearchArgs, rethrowGithubToolError, safeSlice, sanitizeUntrustedText, toolNameForKind, wrapFencedCode, } from './tools.js';
export type { GithubFileOutput, GithubGitKind, GithubIssuePrKind, GithubReadKind, GithubRepoKind, GithubSearchOutput, GithubSearchOutputItem, ParsedGitArgs, ParsedIssuePrArgs, ParsedRepoArgs, } from './tools.js';
/** Cordis plugin name used by loader diagnostics. */
export declare const name = "dsh-plugin-github";
/** Services required before the plugin starts. */
export declare const inject: string[];
/** Default cooperative tool-call timeout budget (ms): 2s above default requestTimeoutMs so internal timeouts surface GITHUB_REQUEST_FAILED deterministically. */
export declare const DEFAULT_GITHUB_TOOL_TIMEOUT_MS = 32000;
/** Default page-size ceiling for github_search. */
export declare const DEFAULT_GITHUB_SEARCH_MAX_PER_PAGE = 30;
/** Environment variable naming the optional GitHub access token. */
export declare const DEFAULT_TOKEN_ENV = "GITHUB_TOKEN";
/** Plugin config; every field is optional with env and constant defaults. */
export interface Config {
    /** API base URL override; defaults to api.github.com. */
    baseUrl?: string;
    /** Optional bare GitHub Enterprise hostnames allowed in URL shortcuts in addition to github.com. */
    allowedUrlHosts?: string[];
    /** Literal Bearer token; prefer ctx.credentials, tokenFile, or tokenEnv so no secret enters config files. */
    token?: string;
    /**
     * File holding a read-only GitHub token (supports leading `~/`, max 4 KiB, regular files only).
     * Re-read asynchronously on every request; missing files (`ENOENT`) fall through, while
     * non-regular files, permission errors, oversized, or malformed tokens fail closed.
     */
    tokenFile?: string;
    /** Credential reference (`^[A-Za-z_][A-Za-z0-9_]*$` for ctx.credentials) / environment variable naming the token; defaults to GITHUB_TOKEN. */
    tokenEnv?: string;
    /** User-Agent header. */
    userAgent?: string;
    /** Per-operation timeout (ms). */
    requestTimeoutMs?: number;
    /** Page-size ceiling for github_search. */
    searchMaxPerPage?: number;
    /** File character cap for github_repo(kind="file"). */
    fileMaxChars?: number;
    /** Cooperative timeout budget (ms) for each tool. */
    timeoutMs?: number;
}
export declare const Config: z<Config>;
/**
 * Parse minimal YAML frontmatter (`name`, `description`) from a bundled SKILL.md without extra dependencies.
 * Strips optional UTF-8 BOM and supports both single-line and multiline folded/block scalar `description:` values.
 */
export declare function parseBundledSkillMarkdown(rawInput: string): {
    readonly description: string;
    readonly content: string;
};
/**
 * Register all four GitHub tools and the system prompt section against a
 * self-contained REST provider. Registrations are effect-scoped, so they
 * unregister cleanly with the plugin fiber.
 * @param ctx - context whose tools and systemPrompt registries receive the
 *   registrations.
 * @param config - plugin config (defaults are enforced even if invoked directly without schemastery).
 */
export declare function apply(ctx: Context, config?: Config): void;
