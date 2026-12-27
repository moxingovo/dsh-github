/**
 * dsh-github: one DeepSeek Harness plugin that registers the github_search
 * and github_get tools backed by its self-contained GitHub REST API provider.
 * Anonymous by default; an optional token from the environment unlocks code
 * search and raises the rate limit.
 */
import z from '@deepseek-ai/schemastery';
import { GithubApiProvider, GITHUB_DEFAULT_BASE_URL, GITHUB_DEFAULT_REQUEST_TIMEOUT_MS, GITHUB_DEFAULT_USER_AGENT, GITHUB_SEARCH_MAX_PER_PAGE } from "./provider.js";
import { applyGithubGetTool, applyGithubSearchTool, GITHUB_FILE_MAX_CHARS } from "./tools.js";
export { GithubApiProvider, GITHUB_DEFAULT_ALLOWED_URL_HOSTS, GITHUB_DEFAULT_BASE_URL, GITHUB_DEFAULT_REQUEST_TIMEOUT_MS, GITHUB_DEFAULT_USER_AGENT, GITHUB_ETAG_CACHE_MAX_BYTES, GITHUB_ETAG_CACHE_MAX_ENTRIES, GITHUB_JSON_RESPONSE_MAX_BYTES, GITHUB_PROVIDER_ID, GITHUB_RAW_FILE_MAX_BYTES, GITHUB_SEARCH_MAX_PER_PAGE, GITHUB_SEARCH_RESULT_CAP, assertSafeRepoSegment, buildApiUrl, isCredentialSafeUrl, isLoopbackHostname, mapCommitDetailData, mapCommitsData, mapCompareData, mapContentData, mapDiffFiles, mapFileData, mapIssueCommentsData, mapIssueData, mapPrData, mapPrFilesData, mapPrReviewCommentsData, mapReleaseData, mapReleasesData, mapRepoData, mapSearchData, mapTreeData, normalizeGitRef, normalizeReleaseTag, normalizeRepoPath, parseGithubUrl, patchSkipReason } from "./provider.js";
export { GITHUB_ERROR_CODES, GithubError } from "./types.js";
export { GITHUB_COMMENTS_MAX_CHARS, GITHUB_DIFF_MAX_CHARS, GITHUB_FILE_MAX_CHARS, GITHUB_LIST_DEFAULT_PER_PAGE, GITHUB_RELEASES_DEFAULT_PER_PAGE, GITHUB_RELEASES_MAX_CHARS, GITHUB_RELEASE_MAX_CHARS, GITHUB_SEARCH_DEFAULT_PER_PAGE, applyGithubGetTool, applyGithubSearchTool, formatCommitDetailOutput, formatCommitsOutput, formatCompareOutput, formatDirOutput, formatFileOutput, formatIssueCommentsOutput, formatIssueOutput, formatPrFilesOutput, formatPrOutput, formatPrReviewCommentsOutput, formatReleaseOutput, formatReleasesOutput, formatRepoOutput, formatSearchOutput, formatTreeOutput, githubFileOutput, parseGetArgs, parseSearchArgs, rethrowGithubToolError, safeSlice, } from "./tools.js";
/** Cordis plugin name used by loader diagnostics. */
export const name = 'dsh-plugin-github';
/** Services required before the plugin starts. */
export const inject = ['tools', 'systemPrompt'];
/** Default cooperative tool-call timeout budget (ms). */
export const DEFAULT_GITHUB_TOOL_TIMEOUT_MS = 30_000;
/** Environment variable naming the optional GitHub access token. */
export const DEFAULT_TOKEN_ENV = 'GITHUB_TOKEN';
export const Config = z.object({
    baseUrl: z.string(),
    token: z.string().role('secret'),
    tokenFile: z.string(),
    tokenEnv: z.string().default(DEFAULT_TOKEN_ENV),
    userAgent: z.string(),
    requestTimeoutMs: z.number().min(1).default(GITHUB_DEFAULT_REQUEST_TIMEOUT_MS),
    searchMaxPerPage: z.number().step(1).min(1).max(GITHUB_SEARCH_MAX_PER_PAGE).default(30),
    fileMaxChars: z.number().step(1).min(1).default(GITHUB_FILE_MAX_CHARS),
    timeoutMs: z.number().step(1).min(1).default(DEFAULT_GITHUB_TOOL_TIMEOUT_MS),
});
/** A non-blank trimmed string reading of an optional config value. */
function configured(value) {
    if (value === undefined)
        return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}
/** The model-facing guidance registered with the system prompt. */
const GUIDANCE = 'Use github_search to find GitHub repositories, issues/PRs, or code (requires token); follow up with github_get (by kind+owner+repo or url) to read repo, issue, issue_comments, pr, pr_files, pr_review_comments, commits, commit, compare, tree, dir, file (with optional startLine/endLine), releases, or release in full. Cite the GitHub URL as a markdown link when you use its content.';
/**
 * Register both GitHub tools and the system prompt section against a
 * self-contained REST provider. Registrations are effect-scoped, so they
 * unregister cleanly with the plugin fiber.
 * @param ctx - context whose tools and systemPrompt registries receive the
 *   registrations.
 * @param config - schemastery-defaulted plugin config.
 */
export function apply(ctx, config) {
    const resolved = config;
    const baseUrl = configured(resolved.baseUrl);
    if (baseUrl !== undefined) {
        try {
            const parsed = new URL(baseUrl);
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
                throw new Error('scheme must be http or https');
        }
        catch (cause) {
            throw new Error('dsh-github: baseUrl must be a valid http(s) URL: ' + String(cause));
        }
    }
    const literalToken = configured(resolved.token);
    const tokenFile = configured(resolved.tokenFile);
    const tokenEnvName = configured(resolved.tokenEnv);
    const provider = new GithubApiProvider({
        baseUrl: baseUrl ?? GITHUB_DEFAULT_BASE_URL,
        ...literalToken === undefined ? {} : { token: literalToken },
        ...tokenFile === undefined ? {} : { tokenFile },
        ...tokenEnvName === undefined ? {} : { tokenEnv: tokenEnvName },
        userAgent: configured(resolved.userAgent) ?? GITHUB_DEFAULT_USER_AGENT,
        requestTimeoutMs: resolved.requestTimeoutMs,
    });
    ctx.systemPrompt.section({
        name: 'tool:github',
        order: 2160,
        interpolate: false,
        text: GUIDANCE,
        retirement: 'The GitHub tools are no longer available. Their guidance no longer applies.',
    });
    applyGithubSearchTool(ctx, provider, resolved.searchMaxPerPage, resolved.timeoutMs);
    applyGithubGetTool(ctx, provider, resolved.fileMaxChars, resolved.timeoutMs);
}
//# sourceMappingURL=index.js.map