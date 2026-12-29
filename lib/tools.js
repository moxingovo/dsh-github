/**
 * The four orthogonal model-facing GitHub tools registered in DeepSeek Harness:
 * - `github_search`   — search repositories, issues/PRs, or code
 * - `github_repo`     — repo metadata, recursive tree, dir, file, releases, release
 * - `github_issue_pr` — issue, issue_comments, pr, pr_files, pr_review_comments
 * - `github_git`      — commits, commit, compare
 */
import { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools';
import { GITHUB_COMMENTS_MAX_CHARS, GITHUB_DIFF_MAX_CHARS, GITHUB_FILE_MAX_CHARS, GITHUB_RELEASES_MAX_CHARS, GITHUB_RELEASE_MAX_CHARS, formatCommitDetailOutput, formatCommitsOutput, formatCompareOutput, formatDirOutput, formatFileOutput, formatIssueCommentsOutput, formatIssueOutput, formatPrFilesOutput, formatPrOutput, formatPrReviewCommentsOutput, formatReleaseOutput, formatReleasesOutput, formatRepoOutput, formatSearchOutput, formatTreeOutput, githubFileOutput, sanitizeUntrustedText, wrapFencedCode, } from "./formatters.js";
import { safeSlice } from "./http.js";
import { GithubError } from "./types.js";
import { normalizeGitRef, normalizeReleaseTag, normalizeRepoPath, parseGithubUrl } from "./url.js";
export { GITHUB_COMMENTS_MAX_CHARS, GITHUB_DIFF_MAX_CHARS, GITHUB_FILE_MAX_CHARS, GITHUB_RELEASES_MAX_CHARS, GITHUB_RELEASE_MAX_CHARS, formatCommitDetailOutput, formatCommitsOutput, formatCompareOutput, formatDirOutput, formatFileOutput, formatIssueCommentsOutput, formatIssueOutput, formatPrFilesOutput, formatPrOutput, formatPrReviewCommentsOutput, formatReleaseOutput, formatReleasesOutput, formatRepoOutput, formatSearchOutput, formatTreeOutput, githubFileOutput, safeSlice, sanitizeUntrustedText, wrapFencedCode, };
/**
 * Resolve the host HarnessError base class from dsh-tools' own ToolArgsError
 * prototype without adding a hard dependency on @deepseek-ai/dsh-llm
 * (preserving 0.1.6-0.4.x single-package compatibility).
 */
function resolveHarnessErrorCtor() {
    const proto = Object.getPrototypeOf(ToolArgsError);
    if (typeof proto === 'function' && proto !== Error && proto.prototype instanceof Error) {
        return proto;
    }
    return undefined;
}
/**
 * Re-throw a tool failure so both the DSH 0.3.0+ execution pipeline
 * (`result.error.info = { name, code }` via HarnessError) and the model-facing
 * text (`Error: [CODE] ...`) preserve the structured GithubError code.
 * Guards against future upstream constructor signature drift with a safe fallback.
 */
export function rethrowGithubToolError(error) {
    if (!(error instanceof GithubError))
        throw error;
    const prefix = '[' + error.code + '] ';
    const message = error.message.startsWith(prefix) ? error.message : prefix + error.message;
    const HarnessBase = resolveHarnessErrorCtor();
    if (HarnessBase !== undefined) {
        let wrapped;
        try {
            const candidate = new HarnessBase(message, error.code, { cause: error });
            if (candidate instanceof Error && candidate.code === error.code && candidate.message === message) {
                candidate.name = error.name;
                if (error.statusCode !== undefined) {
                    Object.defineProperty(candidate, 'statusCode', { value: error.statusCode, enumerable: true });
                }
                wrapped = candidate;
            }
        }
        catch {
            // Upstream constructor signature drift: fall back to plain GithubError.
        }
        if (wrapped !== undefined)
            throw wrapped;
    }
    throw new GithubError(message, error.code, {
        cause: error,
        ...(error.statusCode === undefined ? {} : { statusCode: error.statusCode }),
    });
}
/** Default page size for one github_search call. */
export const GITHUB_SEARCH_DEFAULT_PER_PAGE = 10;
/** Default page size for one github_repo(kind="releases") call. */
export const GITHUB_RELEASES_DEFAULT_PER_PAGE = 10;
/** Default page size for paginated PR files / review comments / issue comments / commits calls. */
export const GITHUB_LIST_DEFAULT_PER_PAGE = 20;
const NAME_PATTERN = /^[A-Za-z0-9_.-]+$/;
const SEARCH_KINDS = ['repositories', 'issues', 'code'];
const SEARCH_ORDERS = ['desc', 'asc'];
const REPO_KINDS = ['repo', 'tree', 'dir', 'file', 'releases', 'release'];
const ISSUE_PR_KINDS = ['issue', 'issue_comments', 'pr', 'pr_files', 'pr_review_comments'];
const GIT_KINDS = ['commits', 'commit', 'compare'];
/** Return the canonical tool name owning a given read resource kind. */
export function toolNameForKind(kind) {
    if (REPO_KINDS.includes(kind))
        return 'github_repo';
    if (ISSUE_PR_KINDS.includes(kind))
        return 'github_issue_pr';
    return 'github_git';
}
function assertCleanPath(rawPath) {
    return normalizeRepoPath(rawPath);
}
function resolveOwnerRepo(rawOwner, rawRepo, fromUrl) {
    const owner = (rawOwner !== undefined && rawOwner.trim().length > 0 ? rawOwner : (fromUrl?.owner ?? '')).trim();
    const repo = (rawRepo !== undefined && rawRepo.trim().length > 0 ? rawRepo : (fromUrl?.repo ?? '')).trim();
    if (owner.length === 0)
        throw new GithubError('owner must be a non-empty string', 'GITHUB_BAD_REQUEST');
    if (repo.length === 0)
        throw new GithubError('repo must be a non-empty string', 'GITHUB_BAD_REQUEST');
    if (!NAME_PATTERN.test(owner) || owner === '.' || owner === '..') {
        throw new GithubError('owner must contain only letters, digits, dots, dashes, and underscores ("." and ".." are forbidden)', 'GITHUB_BAD_REQUEST');
    }
    if (!NAME_PATTERN.test(repo) || repo === '.' || repo === '..') {
        throw new GithubError('repo must contain only letters, digits, dots, dashes, and underscores ("." and ".." are forbidden)', 'GITHUB_BAD_REQUEST');
    }
    return { owner, repo };
}
/**
 * Validate `github_search` arguments: a non-blank query, a known scope,
 * optional sort/order, and positive bounded page numbers.
 */
export function parseSearchArgs(args, maxPerPage) {
    if (args.query.trim().length === 0)
        throw new GithubError('query must be a non-empty string', 'GITHUB_BAD_REQUEST');
    const kind = args.kind ?? 'repositories';
    if (!SEARCH_KINDS.includes(kind))
        throw new GithubError('kind must be one of repositories, issues, code', 'GITHUB_BAD_REQUEST');
    const page = args.page ?? 1;
    const defaultPerPage = Math.min(GITHUB_SEARCH_DEFAULT_PER_PAGE, maxPerPage);
    const perPage = args.perPage ?? defaultPerPage;
    if (!Number.isSafeInteger(page) || page < 1)
        throw new GithubError('page must be a positive integer', 'GITHUB_BAD_REQUEST');
    if (!Number.isSafeInteger(perPage) || perPage < 1)
        throw new GithubError('perPage must be a positive integer', 'GITHUB_BAD_REQUEST');
    if (perPage > maxPerPage)
        throw new GithubError('perPage exceeds the maximum of ' + maxPerPage, 'GITHUB_BAD_REQUEST');
    const sort = args.sort === undefined ? undefined : args.sort.trim();
    if (sort !== undefined && sort.length === 0)
        throw new GithubError('sort must be a non-empty string', 'GITHUB_BAD_REQUEST');
    let order;
    if (args.order !== undefined) {
        if (!SEARCH_ORDERS.includes(args.order)) {
            throw new GithubError('order must be one of desc, asc', 'GITHUB_BAD_REQUEST');
        }
        order = args.order;
    }
    return {
        query: args.query.trim(),
        kind: kind,
        page,
        perPage,
        ...(sort === undefined ? {} : { sort }),
        ...(order === undefined ? {} : { order }),
    };
}
/** Validate `github_repo` arguments (repo, tree, dir, file, releases, release). */
export function parseRepoArgs(args, urlOptions) {
    const fromUrl = args.url !== undefined && args.url.trim().length > 0 ? parseGithubUrl(args.url, urlOptions) : undefined;
    const rawKind = args.kind !== undefined && args.kind.trim().length > 0 ? args.kind.trim() : fromUrl?.kind;
    if (rawKind === undefined) {
        throw new GithubError('kind must be one of ' + REPO_KINDS.join(', '), 'GITHUB_BAD_REQUEST');
    }
    if (!REPO_KINDS.includes(rawKind)) {
        const ownerTool = ISSUE_PR_KINDS.includes(rawKind)
            ? 'github_issue_pr'
            : GIT_KINDS.includes(rawKind) ? 'github_git' : undefined;
        const hint = ownerTool !== undefined ? '; use ' + ownerTool + ' for kind "' + rawKind + '"' : '';
        throw new GithubError('github_repo kind must be one of ' + REPO_KINDS.join(', ') + hint, 'GITHUB_BAD_REQUEST');
    }
    const kind = rawKind;
    const { owner, repo } = resolveOwnerRepo(args.owner, args.repo, fromUrl);
    const sameRepoAsUrl = fromUrl !== undefined && owner === fromUrl.owner && repo === fromUrl.repo;
    const inheritedUrlRef = sameRepoAsUrl ? fromUrl.ref : undefined;
    const inheritedUrlTag = sameRepoAsUrl ? fromUrl.tag : undefined;
    const rawRef = args.ref !== undefined && args.ref.trim().length > 0 ? args.ref.trim() : inheritedUrlRef;
    const explicitRefOverride = args.ref !== undefined && args.ref.trim().length > 0 && args.ref.trim() !== fromUrl?.ref;
    // Preserve fromUrl.path when switching branches on a blob file URL, but drop it on repo change or slash-branch dir/tree ref override.
    const inheritUrlPath = sameRepoAsUrl && !((kind === 'dir' || kind === 'tree') && explicitRefOverride);
    const rawPath = args.path !== undefined ? args.path : (inheritUrlPath ? fromUrl?.path : undefined);
    const rawTag = args.tag !== undefined && args.tag.trim().length > 0 ? args.tag.trim() : inheritedUrlTag;
    if (kind === 'tree') {
        const ref = rawRef === undefined ? undefined : normalizeGitRef(rawRef, 'ref');
        const path = rawPath === undefined || rawPath.trim().length === 0 ? undefined : assertCleanPath(rawPath);
        if (args.maxDepth !== undefined && (!Number.isSafeInteger(args.maxDepth) || args.maxDepth < 1 || args.maxDepth > 20)) {
            throw new GithubError('maxDepth must be an integer between 1 and 20', 'GITHUB_BAD_REQUEST');
        }
        return {
            kind,
            owner,
            repo,
            ...(ref === undefined ? {} : { ref }),
            ...(path === undefined || path.length === 0 ? {} : { path }),
            ...(args.maxDepth === undefined ? {} : { maxDepth: args.maxDepth }),
        };
    }
    if (kind === 'releases') {
        const page = args.page ?? 1;
        const perPage = args.perPage ?? GITHUB_RELEASES_DEFAULT_PER_PAGE;
        if (!Number.isSafeInteger(page) || page < 1)
            throw new GithubError('page must be a positive integer', 'GITHUB_BAD_REQUEST');
        if (!Number.isSafeInteger(perPage) || perPage < 1 || perPage > 50)
            throw new GithubError('perPage must be an integer between 1 and 50', 'GITHUB_BAD_REQUEST');
        return { kind, owner, repo, page, perPage };
    }
    if (kind === 'release') {
        if (rawTag === undefined || rawTag.length === 0)
            return { kind, owner, repo };
        return { kind, owner, repo, tag: normalizeReleaseTag(rawTag) };
    }
    if (kind === 'dir') {
        const path = rawPath === undefined ? '' : assertCleanPath(rawPath);
        const ref = rawRef === undefined ? undefined : normalizeGitRef(rawRef, 'ref');
        return { kind, owner, repo, path, ...(ref === undefined ? {} : { ref }) };
    }
    if (kind === 'file') {
        const raw = rawPath === undefined ? '' : rawPath.trim();
        if (raw.length === 0)
            throw new GithubError('path must be a non-empty string for kind file', 'GITHUB_BAD_REQUEST');
        const path = assertCleanPath(raw);
        if (path.length === 0)
            throw new GithubError('path must be a non-empty string for kind file', 'GITHUB_BAD_REQUEST');
        const ref = rawRef === undefined ? undefined : normalizeGitRef(rawRef, 'ref');
        // Inherit URL line range only when still targeting the same repo, file, and ref; explicit startLine/endLine override symmetrically.
        const sameFileAndRefAsUrl = sameRepoAsUrl && path === fromUrl.path && ref === fromUrl.ref;
        const urlStartLine = sameFileAndRefAsUrl ? fromUrl.startLine : undefined;
        const urlEndLine = sameFileAndRefAsUrl ? fromUrl.endLine : undefined;
        const startLine = args.startLine ?? (args.endLine !== undefined ? undefined : urlStartLine);
        const endLine = args.endLine ?? (args.startLine !== undefined ? undefined : urlEndLine);
        if (startLine !== undefined && (!Number.isSafeInteger(startLine) || startLine < 1)) {
            throw new GithubError('startLine must be a positive integer', 'GITHUB_BAD_REQUEST');
        }
        if (endLine !== undefined && (!Number.isSafeInteger(endLine) || endLine < 1)) {
            throw new GithubError('endLine must be a positive integer', 'GITHUB_BAD_REQUEST');
        }
        if (startLine !== undefined && endLine !== undefined && endLine < startLine) {
            throw new GithubError('endLine must be >= startLine', 'GITHUB_BAD_REQUEST');
        }
        return {
            kind,
            owner,
            repo,
            path,
            ...(ref === undefined ? {} : { ref }),
            ...(startLine === undefined ? {} : { startLine }),
            ...(endLine === undefined ? {} : { endLine }),
        };
    }
    return { kind, owner, repo };
}
/** Validate `github_issue_pr` arguments (issue, issue_comments, pr, pr_files, pr_review_comments). */
export function parseIssuePrArgs(args, urlOptions) {
    const fromUrl = args.url !== undefined && args.url.trim().length > 0 ? parseGithubUrl(args.url, urlOptions) : undefined;
    const rawKind = args.kind !== undefined && args.kind.trim().length > 0 ? args.kind.trim() : fromUrl?.kind;
    if (rawKind === undefined) {
        throw new GithubError('kind must be one of ' + ISSUE_PR_KINDS.join(', '), 'GITHUB_BAD_REQUEST');
    }
    if (!ISSUE_PR_KINDS.includes(rawKind)) {
        const ownerTool = REPO_KINDS.includes(rawKind)
            ? 'github_repo'
            : GIT_KINDS.includes(rawKind) ? 'github_git' : undefined;
        const hint = ownerTool !== undefined ? '; use ' + ownerTool + ' for kind "' + rawKind + '"' : '';
        throw new GithubError('github_issue_pr kind must be one of ' + ISSUE_PR_KINDS.join(', ') + hint, 'GITHUB_BAD_REQUEST');
    }
    const kind = rawKind;
    const { owner, repo } = resolveOwnerRepo(args.owner, args.repo, fromUrl);
    const number = args.number ?? fromUrl?.number;
    if (number === undefined || !Number.isSafeInteger(number) || number < 1) {
        throw new GithubError('number must be a positive integer for kind ' + kind, 'GITHUB_BAD_REQUEST');
    }
    if (kind === 'issue' || kind === 'pr') {
        return { kind, owner, repo, number };
    }
    const page = args.page ?? 1;
    const perPage = args.perPage ?? GITHUB_LIST_DEFAULT_PER_PAGE;
    if (!Number.isSafeInteger(page) || page < 1)
        throw new GithubError('page must be a positive integer', 'GITHUB_BAD_REQUEST');
    if (!Number.isSafeInteger(perPage) || perPage < 1 || perPage > 50)
        throw new GithubError('perPage must be an integer between 1 and 50', 'GITHUB_BAD_REQUEST');
    if (kind === 'pr_files') {
        const rawPath = args.path !== undefined ? args.path : fromUrl?.path;
        const path = rawPath === undefined || rawPath.trim().length === 0 ? undefined : assertCleanPath(rawPath);
        return { kind, owner, repo, number, page, perPage, ...(path === undefined || path.length === 0 ? {} : { path }) };
    }
    return { kind, owner, repo, number, page, perPage };
}
/** Validate `github_git` arguments (commits, commit, compare). */
export function parseGitArgs(args, urlOptions) {
    const fromUrl = args.url !== undefined && args.url.trim().length > 0 ? parseGithubUrl(args.url, urlOptions) : undefined;
    const rawKind = args.kind !== undefined && args.kind.trim().length > 0 ? args.kind.trim() : fromUrl?.kind;
    if (rawKind === undefined) {
        throw new GithubError('kind must be one of ' + GIT_KINDS.join(', '), 'GITHUB_BAD_REQUEST');
    }
    if (!GIT_KINDS.includes(rawKind)) {
        const ownerTool = REPO_KINDS.includes(rawKind)
            ? 'github_repo'
            : ISSUE_PR_KINDS.includes(rawKind) ? 'github_issue_pr' : undefined;
        const hint = ownerTool !== undefined ? '; use ' + ownerTool + ' for kind "' + rawKind + '"' : '';
        throw new GithubError('github_git kind must be one of ' + GIT_KINDS.join(', ') + hint, 'GITHUB_BAD_REQUEST');
    }
    const kind = rawKind;
    const { owner, repo } = resolveOwnerRepo(args.owner, args.repo, fromUrl);
    const sameRepoAsUrl = fromUrl !== undefined && owner === fromUrl.owner && repo === fromUrl.repo;
    const rawRef = args.ref !== undefined && args.ref.trim().length > 0 ? args.ref.trim() : (sameRepoAsUrl ? fromUrl.ref : undefined);
    const explicitRefOverride = args.ref !== undefined && args.ref.trim().length > 0 && args.ref.trim() !== fromUrl?.ref;
    const inheritedUrlPath = sameRepoAsUrl && !explicitRefOverride ? fromUrl.path : undefined;
    const rawPath = args.path !== undefined ? args.path : inheritedUrlPath;
    const rawBase = args.base !== undefined && args.base.trim().length > 0 ? args.base.trim() : (sameRepoAsUrl ? fromUrl.base : undefined);
    const rawHead = args.head !== undefined && args.head.trim().length > 0 ? args.head.trim() : (sameRepoAsUrl ? fromUrl.head : undefined);
    if (kind === 'commit') {
        if (rawRef === undefined || rawRef.length === 0) {
            throw new GithubError('ref (commit SHA, branch, or tag) must be a non-empty string for kind commit', 'GITHUB_BAD_REQUEST');
        }
        return { kind, owner, repo, ref: normalizeGitRef(rawRef, 'ref') };
    }
    if (kind === 'compare') {
        if (rawBase === undefined || rawBase.length === 0) {
            throw new GithubError('base must be a non-empty string for kind compare', 'GITHUB_BAD_REQUEST');
        }
        if (rawHead === undefined || rawHead.length === 0) {
            throw new GithubError('head must be a non-empty string for kind compare', 'GITHUB_BAD_REQUEST');
        }
        return { kind, owner, repo, base: normalizeGitRef(rawBase, 'base'), head: normalizeGitRef(rawHead, 'head') };
    }
    const page = args.page ?? 1;
    const perPage = args.perPage ?? GITHUB_LIST_DEFAULT_PER_PAGE;
    if (!Number.isSafeInteger(page) || page < 1)
        throw new GithubError('page must be a positive integer', 'GITHUB_BAD_REQUEST');
    if (!Number.isSafeInteger(perPage) || perPage < 1 || perPage > 50)
        throw new GithubError('perPage must be an integer between 1 and 50', 'GITHUB_BAD_REQUEST');
    const ref = rawRef === undefined ? undefined : normalizeGitRef(rawRef, 'ref');
    const path = rawPath === undefined || rawPath.trim().length === 0 ? undefined : assertCleanPath(rawPath);
    const author = args.author?.trim();
    const since = args.since?.trim();
    const until = args.until?.trim();
    return {
        kind,
        owner,
        repo,
        page,
        perPage,
        ...(ref === undefined ? {} : { ref }),
        ...(path === undefined || path.length === 0 ? {} : { path }),
        ...(author === undefined || author.length === 0 ? {} : { author }),
        ...(since === undefined || since.length === 0 ? {} : { since }),
        ...(until === undefined || until.length === 0 ? {} : { until }),
    };
}
const releaseSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        id: { type: 'number', required: true },
        tagName: { type: 'string', required: true },
        name: { type: 'string', required: true },
        body: { type: 'string', required: true },
        draft: { type: 'boolean', required: true },
        prerelease: { type: 'boolean', required: true },
        author: { type: 'string', required: true },
        htmlUrl: { type: 'string', required: true },
        createdAt: { type: 'string', required: true },
        publishedAt: { type: 'string', required: true },
        assets: {
            type: 'array',
            required: true,
            items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    name: { type: 'string', required: true },
                    size: { type: 'number', required: true },
                    downloadCount: { type: 'number', required: true },
                    downloadUrl: { type: 'string', required: true },
                },
            },
        },
    },
};
const diffFileSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        filename: { type: 'string', required: true },
        status: { type: 'string', required: true },
        additions: { type: 'number', required: true },
        deletions: { type: 'number', required: true },
        changes: { type: 'number', required: true },
        previousFilename: { type: 'string' },
        patch: { type: 'string' },
        patchOmittedReason: { type: 'string' },
    },
};
const commitSummarySchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        sha: { type: 'string', required: true },
        message: { type: 'string', required: true },
        author: { type: 'string', required: true },
        authorDate: { type: 'string', required: true },
        htmlUrl: { type: 'string', required: true },
    },
};
function buildUrlOptions(allowedUrlHosts) {
    return allowedUrlHosts !== undefined && allowedUrlHosts.length > 0
        ? { allowedHosts: allowedUrlHosts }
        : undefined;
}
function presentReadCall(fallbackLabel, args) {
    if (args.url !== undefined && args.url.trim().length > 0) {
        const label = (args.kind !== undefined && args.kind.trim().length > 0 ? args.kind.trim() + ' ' : '') + args.url.trim();
        return { card: 'generic', title: label, kind: 'read', rawInput: label };
    }
    const kind = args.kind ?? fallbackLabel;
    const targetRepo = (args.owner ?? '') + '/' + (args.repo ?? '');
    let suffix = '';
    if (typeof args.number === 'number' && Number.isSafeInteger(args.number)) {
        suffix = '#' + String(args.number);
        if (args.path !== undefined && args.path.trim().length > 0)
            suffix += ':' + args.path.trim();
    }
    else if (args.base !== undefined && args.base.trim().length > 0 && args.head !== undefined && args.head.trim().length > 0) {
        suffix = ' ' + args.base.trim() + '...' + args.head.trim();
    }
    else if (args.tag !== undefined && args.tag.trim().length > 0) {
        suffix = '@' + args.tag.trim();
    }
    else {
        if (args.ref !== undefined && args.ref.trim().length > 0)
            suffix += '@' + args.ref.trim();
        if (args.path !== undefined && args.path.trim().length > 0)
            suffix += ':' + args.path.trim();
    }
    const label = kind + ' ' + targetRepo + suffix;
    return { card: 'generic', title: label, kind: 'read', rawInput: label };
}
/** Register the `github_search` tool. */
export function applyGithubSearchTool(ctx, service, maxPerPage, timeoutMs) {
    const defaultPerPage = Math.min(GITHUB_SEARCH_DEFAULT_PER_PAGE, maxPerPage);
    ctx.tools.register(defineTool({
        name: 'github_search',
        host: 'independent',
        description: 'Search GitHub repositories, issues/PRs, or code (code search requires GITHUB_TOKEN) by query using native GitHub search syntax. Follow up with github_repo, github_issue_pr, or github_git for full details.',
        parameters: {
            query: { type: 'string', required: true, description: 'The GitHub search query.' },
            kind: { type: 'string', enum: [...SEARCH_KINDS], description: 'Scope: repositories (default), issues (includes pull requests), or code (requires token).' },
            sort: { type: 'string', description: 'Optional sort field (e.g. stars, forks, updated for repositories; comments, reactions, created, updated for issues).' },
            order: { type: 'string', enum: [...SEARCH_ORDERS], description: 'Optional sort direction: desc (default) or asc.' },
            page: { type: 'number', description: '1-based result page. Defaults to 1.' },
            perPage: { type: 'number', description: 'Results per page (1-' + String(maxPerPage) + ', defaults to ' + String(defaultPerPage) + ').' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    kind: { type: 'string', required: true },
                    totalCount: { type: 'number', required: true },
                    page: { type: 'number', required: true },
                    perPage: { type: 'number', required: true },
                    hasMore: { type: 'boolean', required: true },
                    items: {
                        type: 'array',
                        required: true,
                        items: {
                            type: 'object',
                            additionalProperties: false,
                            properties: {
                                kind: { type: 'string', required: true },
                                number: { type: 'number' },
                                htmlUrl: { type: 'string', required: true },
                                title: { type: 'string', required: true },
                                description: { type: 'string', required: true },
                                author: { type: 'string', required: true },
                                state: { type: 'string', required: true },
                                stars: { type: 'number', required: true },
                                comments: { type: 'number', required: true },
                                createdAt: { type: 'string', required: true },
                                repository: { type: 'string' },
                            },
                        },
                    },
                },
            },
            render: (_args, value) => [{ type: 'text', text: formatSearchOutput(value) }],
        },
        timeoutMs,
        isConcurrencySafe: () => true,
        async execute(args, exec) {
            try {
                const input = parseSearchArgs(args, maxPerPage);
                const result = await service.search(input, exec.signal);
                return { ...result, items: [...result.items] };
            }
            catch (error) {
                rethrowGithubToolError(error);
            }
        },
        presentCall: (args) => ({ card: 'generic', title: args.query, kind: 'search', rawInput: args.query }),
        presentResult: (_args, _result) => undefined,
    }));
}
/** Register the `github_repo` tool (repo, tree, dir, file, releases, release). */
export function applyGithubRepoTool(ctx, service, maxChars, timeoutMs, allowedUrlHosts) {
    const urlOptions = buildUrlOptions(allowedUrlHosts);
    ctx.tools.register(defineTool({
        name: 'github_repo',
        host: 'independent',
        description: 'Inspect GitHub repository structure, files, and releases by kind+owner+repo or url: repo, tree (recursive skeleton), dir, file (supports startLine/endLine, #L line anchors & 1-5MB raw fallback), releases, or release.',
        parameters: {
            kind: { type: 'string', enum: [...REPO_KINDS], description: 'Resource kind (required unless inferred from url): repo, tree, dir, file, releases, or release.' },
            url: { type: 'string', description: 'Optional GitHub repo/blob/tree/releases URL (supports #L10-L25 / #L10C1-L25C15 line anchors).' },
            owner: { type: 'string', description: 'Repository owner (required unless url is given).' },
            repo: { type: 'string', description: 'Repository name (required unless url is given).' },
            path: { type: 'string', description: 'File/dir path (for file, dir) or path prefix filter (for tree).' },
            ref: { type: 'string', description: 'Branch, tag, or commit SHA (for file, dir, tree).' },
            startLine: { type: 'number', description: 'Optional 1-based start line for kind file.' },
            endLine: { type: 'number', description: 'Optional 1-based end line (inclusive) for kind file.' },
            maxDepth: { type: 'number', description: 'Optional max relative path depth (1-20) for kind tree.' },
            tag: { type: 'string', description: 'Release tag name for kind release (omit for latest non-prerelease release).' },
            page: { type: 'number', description: '1-based page for kind releases. Defaults to 1.' },
            perPage: { type: 'number', description: 'Items per page for kind releases (1-50; defaults to 10).' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    kind: { type: 'string', required: true },
                    repo: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            fullName: { type: 'string', required: true },
                            htmlUrl: { type: 'string', required: true },
                            description: { type: 'string', required: true },
                            stars: { type: 'number', required: true },
                            forks: { type: 'number', required: true },
                            openIssues: { type: 'number', required: true },
                            language: { type: 'string', required: true },
                            license: { type: 'string', required: true },
                            topics: { type: 'array', required: true, items: { type: 'string' } },
                            homepage: { type: 'string', required: true },
                            defaultBranch: { type: 'string', required: true },
                            archived: { type: 'boolean', required: true },
                            createdAt: { type: 'string', required: true },
                            pushedAt: { type: 'string', required: true },
                        },
                    },
                    tree: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            owner: { type: 'string', required: true },
                            repo: { type: 'string', required: true },
                            ref: { type: 'string', required: true },
                            sha: { type: 'string', required: true },
                            truncated: { type: 'boolean', required: true },
                            htmlUrl: { type: 'string', required: true },
                            entries: {
                                type: 'array',
                                required: true,
                                items: {
                                    type: 'object',
                                    additionalProperties: false,
                                    properties: {
                                        path: { type: 'string', required: true },
                                        type: { type: 'string', required: true },
                                        size: { type: 'number', required: true },
                                        sha: { type: 'string', required: true },
                                    },
                                },
                            },
                        },
                    },
                    file: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            path: { type: 'string', required: true },
                            htmlUrl: { type: 'string', required: true },
                            size: { type: 'number', required: true },
                            truncated: { type: 'boolean', required: true },
                            content: { type: 'string', required: true },
                            isBinary: { type: 'boolean' },
                            startLine: { type: 'number' },
                            endLine: { type: 'number' },
                            totalLines: { type: 'number' },
                        },
                    },
                    dir: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            path: { type: 'string', required: true },
                            htmlUrl: { type: 'string', required: true },
                            entries: {
                                type: 'array',
                                required: true,
                                items: {
                                    type: 'object',
                                    additionalProperties: false,
                                    properties: {
                                        name: { type: 'string', required: true },
                                        path: { type: 'string', required: true },
                                        type: { type: 'string', required: true },
                                        size: { type: 'number', required: true },
                                        htmlUrl: { type: 'string', required: true },
                                    },
                                },
                            },
                        },
                    },
                    releases: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            owner: { type: 'string', required: true },
                            repo: { type: 'string', required: true },
                            page: { type: 'number', required: true },
                            perPage: { type: 'number', required: true },
                            hasMore: { type: 'boolean', required: true },
                            items: { type: 'array', required: true, items: releaseSchema },
                        },
                    },
                    release: releaseSchema,
                },
            },
            render: (_args, value) => [{ type: 'text', text: renderRepoOutput(value) }],
        },
        timeoutMs,
        isConcurrencySafe: () => true,
        async execute(args, exec) {
            try {
                const input = parseRepoArgs(args, urlOptions);
                if (input.kind === 'repo') {
                    const repo = await service.repo({ owner: input.owner, repo: input.repo }, exec.signal);
                    return { kind: input.kind, repo: { ...repo, topics: [...repo.topics] } };
                }
                if (input.kind === 'tree') {
                    const tree = await service.tree({
                        owner: input.owner,
                        repo: input.repo,
                        ...(input.ref === undefined ? {} : { ref: input.ref }),
                        ...(input.path === undefined ? {} : { path: input.path }),
                        ...(input.maxDepth === undefined ? {} : { maxDepth: input.maxDepth }),
                    }, exec.signal);
                    return { kind: input.kind, tree: { ...tree, entries: [...tree.entries] } };
                }
                if (input.kind === 'releases') {
                    const releases = await service.releases({ owner: input.owner, repo: input.repo, page: input.page ?? 1, perPage: input.perPage ?? GITHUB_RELEASES_DEFAULT_PER_PAGE }, exec.signal);
                    return {
                        kind: input.kind,
                        releases: {
                            ...releases,
                            items: releases.items.map(item => ({ ...item, assets: [...item.assets] })),
                        },
                    };
                }
                if (input.kind === 'release') {
                    const release = await service.release({ owner: input.owner, repo: input.repo, ...(input.tag === undefined ? {} : { tag: input.tag }) }, exec.signal);
                    return { kind: input.kind, release: { ...release, assets: [...release.assets] } };
                }
                if (input.kind === 'dir') {
                    const dir = await service.dir({ owner: input.owner, repo: input.repo, path: input.path ?? '', ...(input.ref === undefined ? {} : { ref: input.ref }) }, exec.signal);
                    return { kind: 'dir', dir: { ...dir, entries: [...dir.entries] } };
                }
                const content = await service.file({ owner: input.owner, repo: input.repo, path: input.path, ...(input.ref === undefined ? {} : { ref: input.ref }) }, exec.signal);
                if (content.entryType === 'dir') {
                    return { kind: 'dir', dir: { path: content.path, htmlUrl: content.htmlUrl, entries: [...content.entries] } };
                }
                return { kind: 'file', file: githubFileOutput(content, maxChars, input.startLine, input.endLine) };
            }
            catch (error) {
                rethrowGithubToolError(error);
            }
        },
        presentCall: (args) => presentReadCall('repo', args),
        presentResult: (_args, _result) => undefined,
    }));
}
/** Register the `github_issue_pr` tool (issue, issue_comments, pr, pr_files, pr_review_comments). */
export function applyGithubIssuePrTool(ctx, service, timeoutMs, allowedUrlHosts) {
    const urlOptions = buildUrlOptions(allowedUrlHosts);
    ctx.tools.register(defineTool({
        name: 'github_issue_pr',
        host: 'independent',
        description: 'Inspect GitHub issues, pull requests, diffs, and discussions by kind+owner+repo+number or url: issue, issue_comments, pr, pr_files (paginated diff skipping lockfiles/binaries), or pr_review_comments (inline code review comments).',
        parameters: {
            kind: { type: 'string', enum: [...ISSUE_PR_KINDS], description: 'Resource kind (required unless inferred from url): issue, issue_comments, pr, pr_files, or pr_review_comments.' },
            url: { type: 'string', description: 'Optional GitHub issue/PR URL (supports /pull/N/files, #discussion_rN, and #issuecomment-N).' },
            owner: { type: 'string', description: 'Repository owner (required unless url is given).' },
            repo: { type: 'string', description: 'Repository name (required unless url is given).' },
            number: { type: 'number', description: 'Issue or pull request number (required unless inferred from url).' },
            path: { type: 'string', description: 'Optional path prefix filter for kind pr_files.' },
            page: { type: 'number', description: '1-based page for paginated kinds (issue_comments, pr_files, pr_review_comments). Defaults to 1.' },
            perPage: { type: 'number', description: 'Items per page (1-50; defaults to 20).' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    kind: { type: 'string', required: true },
                    issue: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            number: { type: 'number', required: true },
                            title: { type: 'string', required: true },
                            body: { type: 'string', required: true },
                            state: { type: 'string', required: true },
                            author: { type: 'string', required: true },
                            labels: { type: 'array', required: true, items: { type: 'string' } },
                            comments: { type: 'number', required: true },
                            htmlUrl: { type: 'string', required: true },
                            createdAt: { type: 'string', required: true },
                            updatedAt: { type: 'string', required: true },
                            pullRequest: { type: 'boolean', required: true },
                        },
                    },
                    issueComments: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            owner: { type: 'string', required: true },
                            repo: { type: 'string', required: true },
                            number: { type: 'number', required: true },
                            page: { type: 'number', required: true },
                            perPage: { type: 'number', required: true },
                            hasMore: { type: 'boolean', required: true },
                            items: {
                                type: 'array',
                                required: true,
                                items: {
                                    type: 'object',
                                    additionalProperties: false,
                                    properties: {
                                        id: { type: 'number', required: true },
                                        author: { type: 'string', required: true },
                                        body: { type: 'string', required: true },
                                        htmlUrl: { type: 'string', required: true },
                                        createdAt: { type: 'string', required: true },
                                        updatedAt: { type: 'string', required: true },
                                        reactionsTotal: { type: 'number', required: true },
                                    },
                                },
                            },
                        },
                    },
                    pr: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            number: { type: 'number', required: true },
                            title: { type: 'string', required: true },
                            body: { type: 'string', required: true },
                            state: { type: 'string', required: true },
                            draft: { type: 'boolean', required: true },
                            merged: { type: 'boolean', required: true },
                            mergeableState: { type: 'string', required: true },
                            author: { type: 'string', required: true },
                            baseRef: { type: 'string', required: true },
                            baseSha: { type: 'string', required: true },
                            headRef: { type: 'string', required: true },
                            headSha: { type: 'string', required: true },
                            additions: { type: 'number', required: true },
                            deletions: { type: 'number', required: true },
                            changedFiles: { type: 'number', required: true },
                            commits: { type: 'number', required: true },
                            comments: { type: 'number', required: true },
                            reviewComments: { type: 'number', required: true },
                            labels: { type: 'array', required: true, items: { type: 'string' } },
                            htmlUrl: { type: 'string', required: true },
                            createdAt: { type: 'string', required: true },
                            updatedAt: { type: 'string', required: true },
                            mergedAt: { type: 'string', required: true },
                        },
                    },
                    prFiles: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            owner: { type: 'string', required: true },
                            repo: { type: 'string', required: true },
                            number: { type: 'number', required: true },
                            page: { type: 'number', required: true },
                            perPage: { type: 'number', required: true },
                            hasMore: { type: 'boolean', required: true },
                            items: { type: 'array', required: true, items: diffFileSchema },
                        },
                    },
                    prReviewComments: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            owner: { type: 'string', required: true },
                            repo: { type: 'string', required: true },
                            number: { type: 'number', required: true },
                            page: { type: 'number', required: true },
                            perPage: { type: 'number', required: true },
                            hasMore: { type: 'boolean', required: true },
                            items: {
                                type: 'array',
                                required: true,
                                items: {
                                    type: 'object',
                                    additionalProperties: false,
                                    properties: {
                                        id: { type: 'number', required: true },
                                        author: { type: 'string', required: true },
                                        body: { type: 'string', required: true },
                                        path: { type: 'string', required: true },
                                        line: { type: 'number' },
                                        originalLine: { type: 'number' },
                                        side: { type: 'string' },
                                        commitId: { type: 'string', required: true },
                                        inReplyToId: { type: 'number' },
                                        diffHunk: { type: 'string', required: true },
                                        htmlUrl: { type: 'string', required: true },
                                        createdAt: { type: 'string', required: true },
                                        updatedAt: { type: 'string', required: true },
                                        reactionsTotal: { type: 'number', required: true },
                                    },
                                },
                            },
                        },
                    },
                },
            },
            render: (_args, value) => [{ type: 'text', text: renderIssuePrOutput(value) }],
        },
        timeoutMs,
        isConcurrencySafe: () => true,
        async execute(args, exec) {
            try {
                const input = parseIssuePrArgs(args, urlOptions);
                if (input.kind === 'issue') {
                    const issue = await service.issue({ owner: input.owner, repo: input.repo, number: input.number }, exec.signal);
                    return { kind: input.kind, issue: { ...issue, labels: [...issue.labels] } };
                }
                if (input.kind === 'issue_comments') {
                    const issueComments = await service.issueComments({ owner: input.owner, repo: input.repo, number: input.number, page: input.page ?? 1, perPage: input.perPage ?? GITHUB_LIST_DEFAULT_PER_PAGE }, exec.signal);
                    return { kind: input.kind, issueComments: { ...issueComments, items: [...issueComments.items] } };
                }
                if (input.kind === 'pr') {
                    const pr = await service.pr({ owner: input.owner, repo: input.repo, number: input.number }, exec.signal);
                    return { kind: input.kind, pr: { ...pr, labels: [...pr.labels] } };
                }
                if (input.kind === 'pr_files') {
                    const prFiles = await service.prFiles({
                        owner: input.owner,
                        repo: input.repo,
                        number: input.number,
                        page: input.page ?? 1,
                        perPage: input.perPage ?? GITHUB_LIST_DEFAULT_PER_PAGE,
                        ...(input.path === undefined ? {} : { path: input.path }),
                    }, exec.signal);
                    return { kind: input.kind, prFiles: { ...prFiles, items: [...prFiles.items] } };
                }
                const prReviewComments = await service.prReviewComments({ owner: input.owner, repo: input.repo, number: input.number, page: input.page ?? 1, perPage: input.perPage ?? GITHUB_LIST_DEFAULT_PER_PAGE }, exec.signal);
                return { kind: input.kind, prReviewComments: { ...prReviewComments, items: [...prReviewComments.items] } };
            }
            catch (error) {
                rethrowGithubToolError(error);
            }
        },
        presentCall: (args) => presentReadCall('issue_pr', args),
        presentResult: (_args, _result) => undefined,
    }));
}
/** Register the `github_git` tool (commits, commit, compare). */
export function applyGithubGitTool(ctx, service, timeoutMs, allowedUrlHosts) {
    const urlOptions = buildUrlOptions(allowedUrlHosts);
    ctx.tools.register(defineTool({
        name: 'github_git',
        host: 'independent',
        description: 'Inspect Git commit history, single commit diffs, and branch/tag comparisons by kind+owner+repo or url: commits, commit, or compare (base...head).',
        parameters: {
            kind: { type: 'string', enum: [...GIT_KINDS], description: 'Resource kind (required unless inferred from url): commits, commit, or compare.' },
            url: { type: 'string', description: 'Optional GitHub /commits, /commit/<sha>, or /compare/<base>...<head> URL.' },
            owner: { type: 'string', description: 'Repository owner (required unless url is given).' },
            repo: { type: 'string', description: 'Repository name (required unless url is given).' },
            ref: { type: 'string', description: 'Branch, tag, or commit SHA (required for kind commit; optional filter for kind commits).' },
            path: { type: 'string', description: 'Optional file/directory path filter for kind commits.' },
            base: { type: 'string', description: 'Base branch/tag/SHA for kind compare.' },
            head: { type: 'string', description: 'Head branch/tag/SHA for kind compare.' },
            author: { type: 'string', description: 'Optional author login/email filter for kind commits.' },
            since: { type: 'string', description: 'Optional ISO-8601 start timestamp filter for kind commits.' },
            until: { type: 'string', description: 'Optional ISO-8601 end timestamp filter for kind commits.' },
            page: { type: 'number', description: '1-based page for kind commits. Defaults to 1.' },
            perPage: { type: 'number', description: 'Items per page for kind commits (1-50; defaults to 20).' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    kind: { type: 'string', required: true },
                    commits: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            owner: { type: 'string', required: true },
                            repo: { type: 'string', required: true },
                            ref: { type: 'string' },
                            path: { type: 'string' },
                            page: { type: 'number', required: true },
                            perPage: { type: 'number', required: true },
                            hasMore: { type: 'boolean', required: true },
                            items: { type: 'array', required: true, items: commitSummarySchema },
                        },
                    },
                    commit: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            sha: { type: 'string', required: true },
                            message: { type: 'string', required: true },
                            author: { type: 'string', required: true },
                            authorDate: { type: 'string', required: true },
                            htmlUrl: { type: 'string', required: true },
                            parents: { type: 'array', required: true, items: { type: 'string' } },
                            additions: { type: 'number', required: true },
                            deletions: { type: 'number', required: true },
                            total: { type: 'number', required: true },
                            files: { type: 'array', required: true, items: diffFileSchema },
                        },
                    },
                    compare: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                            owner: { type: 'string', required: true },
                            repo: { type: 'string', required: true },
                            base: { type: 'string', required: true },
                            head: { type: 'string', required: true },
                            status: { type: 'string', required: true },
                            aheadBy: { type: 'number', required: true },
                            behindBy: { type: 'number', required: true },
                            totalCommits: { type: 'number', required: true },
                            htmlUrl: { type: 'string', required: true },
                            commits: { type: 'array', required: true, items: commitSummarySchema },
                            files: { type: 'array', required: true, items: diffFileSchema },
                        },
                    },
                },
            },
            render: (_args, value) => [{ type: 'text', text: renderGitOutput(value) }],
        },
        timeoutMs,
        isConcurrencySafe: () => true,
        async execute(args, exec) {
            try {
                const input = parseGitArgs(args, urlOptions);
                if (input.kind === 'commit') {
                    const commit = await service.commit({ owner: input.owner, repo: input.repo, ref: input.ref }, exec.signal);
                    return { kind: input.kind, commit: { ...commit, parents: [...commit.parents], files: [...commit.files] } };
                }
                if (input.kind === 'compare') {
                    const compare = await service.compare({ owner: input.owner, repo: input.repo, base: input.base, head: input.head }, exec.signal);
                    return { kind: input.kind, compare: { ...compare, commits: [...compare.commits], files: [...compare.files] } };
                }
                const commits = await service.commits({
                    owner: input.owner,
                    repo: input.repo,
                    page: input.page ?? 1,
                    perPage: input.perPage ?? GITHUB_LIST_DEFAULT_PER_PAGE,
                    ...(input.ref === undefined ? {} : { ref: input.ref }),
                    ...(input.path === undefined ? {} : { path: input.path }),
                    ...(input.author === undefined ? {} : { author: input.author }),
                    ...(input.since === undefined ? {} : { since: input.since }),
                    ...(input.until === undefined ? {} : { until: input.until }),
                }, exec.signal);
                return { kind: input.kind, commits: { ...commits, items: [...commits.items] } };
            }
            catch (error) {
                rethrowGithubToolError(error);
            }
        },
        presentCall: (args) => presentReadCall('git', args),
        presentResult: (_args, _result) => undefined,
    }));
}
function renderRepoOutput(value) {
    switch (value.kind) {
        case 'repo': return formatRepoOutput(value.repo);
        case 'tree': return formatTreeOutput(value.tree);
        case 'releases': return formatReleasesOutput(value.releases);
        case 'release': return formatReleaseOutput(value.release);
        case 'dir': return formatDirOutput(value.dir);
        default: return formatFileOutput(value.file);
    }
}
function renderIssuePrOutput(value) {
    switch (value.kind) {
        case 'issue': return formatIssueOutput(value.issue);
        case 'issue_comments': return formatIssueCommentsOutput(value.issueComments);
        case 'pr': return formatPrOutput(value.pr);
        case 'pr_files': return formatPrFilesOutput(value.prFiles);
        default: return formatPrReviewCommentsOutput(value.prReviewComments);
    }
}
function renderGitOutput(value) {
    switch (value.kind) {
        case 'commit': return formatCommitDetailOutput(value.commit);
        case 'compare': return formatCompareOutput(value.compare);
        default: return formatCommitsOutput(value.commits);
    }
}
