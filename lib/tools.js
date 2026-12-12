/**
 * The model-facing github_search and github_get tools, bounded at the
 * value/render level for file content, issue comments, and releases.
 */
import { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools';
import { normalizeReleaseTag, safeSlice } from "./provider.js";
import { GithubError } from "./types.js";
export { safeSlice };
/**
 * Resolve the host HarnessError base class from dsh-tools' own ToolArgsError
 * prototype without adding a hard dependency on @deepseek-ai/dsh-error or
 * @deepseek-ai/dsh-llm (preserving 0.1.x-0.3.x single-package compatibility).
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
 * Non-GithubError values (such as AbortError / signal.reason) propagate intact.
 */
export function rethrowGithubToolError(error) {
    if (!(error instanceof GithubError))
        throw error;
    const prefix = '[' + error.code + '] ';
    const message = error.message.startsWith(prefix) ? error.message : prefix + error.message;
    const HarnessBase = resolveHarnessErrorCtor();
    if (HarnessBase !== undefined) {
        const wrapped = new HarnessBase(message, error.code, { cause: error });
        wrapped.name = error.name;
        if (error.statusCode !== undefined) {
            Object.defineProperty(wrapped, 'statusCode', { value: error.statusCode, enumerable: true });
        }
        throw wrapped;
    }
    throw new GithubError(message, error.code, {
        cause: error,
        ...(error.statusCode === undefined ? {} : { statusCode: error.statusCode }),
    });
}
/** Default page size for one github_search call. */
export const GITHUB_SEARCH_DEFAULT_PER_PAGE = 10;
/** Default cap on the file characters one call returns. */
export const GITHUB_FILE_MAX_CHARS = 200_000;
/** Default cap on issue comments text one call returns. */
export const GITHUB_COMMENTS_MAX_CHARS = 60_000;
/** Default page size for one github_get(kind="releases") call. */
export const GITHUB_RELEASES_DEFAULT_PER_PAGE = 10;
/** Default cap on release list text one call returns. */
export const GITHUB_RELEASES_MAX_CHARS = 60_000;
/** Default cap on single release notes text one call returns. */
export const GITHUB_RELEASE_MAX_CHARS = 60_000;
/** Accepted GitHub owner and repository name characters. */
const NAME_PATTERN = new RegExp('^[A-Za-z0-9_.-]+$');
/** The search scopes github_search accepts. */
const SEARCH_KINDS = ['repositories', 'issues', 'code'];
/** The kinds github_get accepts. */
const GET_KINDS = ['repo', 'issue', 'issue_comments', 'file', 'dir', 'releases', 'release'];
function assertCleanPath(rawPath) {
    const cleaned = rawPath.trim().replace(/^\/+|\/+$/g, '');
    if (cleaned.length === 0)
        return '';
    for (const seg of cleaned.split('/')) {
        if (seg.length === 0 || seg === '.' || seg === '..') {
            throw new GithubError('path must not contain empty, ".", or ".." segments', 'GITHUB_BAD_REQUEST');
        }
    }
    return cleaned;
}
/**
 * Validate github_search arguments: a non-blank query, a known scope, and
 * positive bounded page numbers.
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
    if (!Number.isInteger(page) || page < 1)
        throw new GithubError('page must be a positive integer', 'GITHUB_BAD_REQUEST');
    if (!Number.isInteger(perPage) || perPage < 1)
        throw new GithubError('perPage must be a positive integer', 'GITHUB_BAD_REQUEST');
    if (perPage > maxPerPage)
        throw new GithubError('perPage exceeds the maximum of ' + maxPerPage, 'GITHUB_BAD_REQUEST');
    return { query: args.query.trim(), kind: kind, page, perPage };
}
/**
 * Validate github_get arguments: the kind, the owner/repo names, and the
 * kind-specific fields.
 */
export function parseGetArgs(args) {
    const kind = args.kind;
    if (!GET_KINDS.includes(kind))
        throw new GithubError('kind must be one of repo, issue, issue_comments, file, dir, releases, release', 'GITHUB_BAD_REQUEST');
    const owner = args.owner.trim();
    const repo = args.repo.trim();
    if (owner.length === 0)
        throw new GithubError('owner must be a non-empty string', 'GITHUB_BAD_REQUEST');
    if (repo.length === 0)
        throw new GithubError('repo must be a non-empty string', 'GITHUB_BAD_REQUEST');
    if (!NAME_PATTERN.test(owner) || owner === '.' || owner === '..')
        throw new GithubError('owner must contain only letters, digits, dots, dashes, and underscores ("." and ".." are forbidden)', 'GITHUB_BAD_REQUEST');
    if (!NAME_PATTERN.test(repo) || repo === '.' || repo === '..')
        throw new GithubError('repo must contain only letters, digits, dots, dashes, and underscores ("." and ".." are forbidden)', 'GITHUB_BAD_REQUEST');
    if (kind === 'issue') {
        if (args.number === undefined || !Number.isInteger(args.number) || args.number < 1)
            throw new GithubError('number must be a positive integer for kind issue', 'GITHUB_BAD_REQUEST');
        return { kind, owner, repo, number: args.number };
    }
    if (kind === 'issue_comments') {
        if (args.number === undefined || !Number.isInteger(args.number) || args.number < 1)
            throw new GithubError('number must be a positive integer for kind issue_comments', 'GITHUB_BAD_REQUEST');
        const page = args.page ?? 1;
        const perPage = args.perPage ?? 20;
        if (!Number.isInteger(page) || page < 1)
            throw new GithubError('page must be a positive integer', 'GITHUB_BAD_REQUEST');
        if (!Number.isInteger(perPage) || perPage < 1 || perPage > 50)
            throw new GithubError('perPage must be an integer between 1 and 50', 'GITHUB_BAD_REQUEST');
        return { kind, owner, repo, number: args.number, page, perPage };
    }
    if (kind === 'releases') {
        const page = args.page ?? 1;
        const perPage = args.perPage ?? GITHUB_RELEASES_DEFAULT_PER_PAGE;
        if (!Number.isInteger(page) || page < 1)
            throw new GithubError('page must be a positive integer', 'GITHUB_BAD_REQUEST');
        if (!Number.isInteger(perPage) || perPage < 1 || perPage > 50)
            throw new GithubError('perPage must be an integer between 1 and 50', 'GITHUB_BAD_REQUEST');
        return { kind, owner, repo, page, perPage };
    }
    if (kind === 'release') {
        if (args.tag === undefined || args.tag.trim().length === 0) {
            return { kind, owner, repo };
        }
        return { kind, owner, repo, tag: normalizeReleaseTag(args.tag) };
    }
    if (kind === 'dir') {
        const path = args.path === undefined ? '' : assertCleanPath(args.path);
        return { kind, owner, repo, path, ...args.ref === undefined || args.ref.trim().length === 0 ? {} : { ref: args.ref.trim() } };
    }
    if (kind === 'file') {
        const raw = args.path === undefined ? '' : args.path.trim();
        if (raw.length === 0)
            throw new GithubError('path must be a non-empty string for kind file', 'GITHUB_BAD_REQUEST');
        const path = assertCleanPath(raw);
        if (path.length === 0)
            throw new GithubError('path must be a non-empty string for kind file', 'GITHUB_BAD_REQUEST');
        return { kind, owner, repo, path, ...args.ref === undefined || args.ref.trim().length === 0 ? {} : { ref: args.ref.trim() } };
    }
    return { kind, owner, repo };
}
/**
 * Bound the file content at the value level, marking any cut.
 */
export function githubFileOutput(file, maxChars) {
    if (file.isBinary === true) {
        return {
            path: file.path,
            htmlUrl: file.htmlUrl,
            size: file.size,
            truncated: false,
            content: '',
            isBinary: true,
        };
    }
    const truncated = file.content.length > maxChars;
    return {
        path: file.path,
        htmlUrl: file.htmlUrl,
        size: file.size,
        truncated,
        content: truncated ? safeSlice(file.content, maxChars) : file.content,
    };
}
/** Format one search result page as the model-facing text block. */
export function formatSearchOutput(result) {
    if (result.items.length === 0) {
        return 'No ' + result.kind + ' found for this query on GitHub.';
    }
    const lines = result.items.map((item) => {
        const meta = [];
        if (item.author.length > 0)
            meta.push('by ' + item.author);
        if (item.stars > 0)
            meta.push('stars: ' + item.stars);
        if (item.comments > 0)
            meta.push('comments: ' + item.comments);
        if (item.state.length > 0)
            meta.push(item.state);
        if (item.createdAt.length > 0)
            meta.push('created: ' + item.createdAt.slice(0, 10));
        const suffix = meta.length > 0 ? ' — ' + meta.join(', ') : '';
        const title = item.kind === 'issue'
            ? (item.number !== undefined ? '#' + String(item.number) + ' ' + item.title : item.title)
            : item.title;
        const label = '[' + title + '](' + item.htmlUrl + ')';
        const collapsedDesc = item.description.replace(/\s+/g, ' ').trim();
        const body = collapsedDesc.length > 0 ? ' — ' + safeSlice(collapsedDesc, 120) : '';
        return '- ' + label + suffix + body;
    });
    const header = 'Found ' + result.totalCount + ' ' + result.kind + ' (page ' + result.page + ', ' + result.items.length + ' shown)';
    const footer = result.hasMore ? 'More pages follow: pass page: ' + (result.page + 1) + ' to continue.' : 'This is the last page.';
    return [header, lines.join('\n'), footer].join('\n\n');
}
/** Format a repository detail as the model-facing text block. */
export function formatRepoOutput(detail) {
    const lines = [
        'Repository: ' + detail.fullName,
        'URL: ' + detail.htmlUrl,
        'Stars: ' + detail.stars + ' | Forks: ' + detail.forks + ' | Open issues: ' + detail.openIssues,
        'Language: ' + (detail.language.length > 0 ? detail.language : 'unknown'),
        'License: ' + (detail.license.length > 0 ? detail.license : 'none'),
        'Default branch: ' + detail.defaultBranch,
        'Archived: ' + detail.archived,
        'Created: ' + detail.createdAt.slice(0, 10) + ' | Last push: ' + detail.pushedAt.slice(0, 10),
    ];
    if (detail.topics.length > 0)
        lines.push('Topics: ' + detail.topics.join(', '));
    if (detail.homepage.length > 0)
        lines.push('Homepage: ' + detail.homepage);
    if (detail.description.length > 0)
        lines.push('Description: ' + detail.description);
    return lines.join('\n');
}
/** Format an issue detail as the model-facing text block. */
export function formatIssueOutput(detail) {
    const kindLabel = detail.pullRequest ? 'Pull request' : 'Issue';
    const lines = [
        kindLabel + ' #' + detail.number + ': ' + detail.title,
        'URL: ' + detail.htmlUrl,
        'State: ' + detail.state + ' | Author: ' + detail.author + ' | Comments: ' + detail.comments,
        'Created: ' + detail.createdAt.slice(0, 10) + ' | Updated: ' + detail.updatedAt.slice(0, 10),
    ];
    if (detail.labels.length > 0)
        lines.push('Labels: ' + detail.labels.join(', '));
    if (detail.body.length > 0)
        lines.push('Body:\n' + detail.body);
    return lines.join('\n');
}
/** Format paginated issue comments as the model-facing text block. */
export function formatIssueCommentsOutput(result, maxChars = GITHUB_COMMENTS_MAX_CHARS) {
    if (result.items.length === 0) {
        return 'No comments on ' + result.owner + '/' + result.repo + '#' + result.number + ' (page ' + result.page + ').';
    }
    const header = 'Comments for ' + result.owner + '/' + result.repo + '#' + result.number + ' (page ' + result.page + ', ' + result.items.length + ' shown)';
    const blocks = result.items.map((c, idx) => {
        const reactions = c.reactionsTotal > 0 ? ', reactions: ' + c.reactionsTotal : '';
        return '### #' + ((result.page - 1) * result.perPage + idx + 1) + ' ' + c.author + ' (' + c.createdAt.slice(0, 10) + reactions + ')\nURL: ' + c.htmlUrl + '\n' + c.body;
    });
    let text = [header, ...blocks].join('\n\n');
    const truncated = text.length > maxChars;
    if (truncated)
        text = safeSlice(text, maxChars) + '\n\n(Output truncated at character limit.)';
    const footer = result.hasMore ? 'More comment pages may follow: pass page: ' + (result.page + 1) + ' to continue.' : 'End of comments.';
    return text + '\n\n' + footer;
}
/** Format a directory listing as the model-facing text block. */
export function formatDirOutput(dir) {
    const header = 'Directory ' + (dir.path.length > 0 ? dir.path : '/') + ' (' + dir.entries.length + ' entries)\nURL: ' + dir.htmlUrl;
    if (dir.entries.length === 0)
        return header + '\n\n(Empty directory)';
    const sorted = [...dir.entries].sort((a, b) => {
        if (a.type === 'dir' && b.type !== 'dir')
            return -1;
        if (a.type !== 'dir' && b.type === 'dir')
            return 1;
        return a.name.localeCompare(b.name);
    });
    const lines = sorted.map(e => {
        const tag = e.type === 'dir' ? '[dir]' : e.type === 'file' ? '[file ' + e.size + 'B]' : '[' + e.type + ']';
        return '- ' + tag + ' ' + e.path;
    });
    return header + '\n\n' + lines.join('\n');
}
/** Format the bounded file output as the model-facing text block. */
export function formatFileOutput(output) {
    if (output.isBinary === true) {
        return 'File ' + output.path + ' (' + output.size + ' bytes, binary file — content omitted)\nURL: ' + output.htmlUrl;
    }
    const header = 'File ' + output.path + ' (' + output.size + ' bytes)\nURL: ' + output.htmlUrl;
    const notice = output.truncated ? '\n\n(Content truncated. Fetch a specific file path for more.)' : '';
    return header + '\n\n' + output.content + notice;
}
function formatUtcTimestamp(iso) {
    if (iso.length === 0)
        return 'unknown';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime()))
        return iso;
    const pad = (n) => String(n).padStart(2, '0');
    return date.getUTCFullYear() + '-' + pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate()) +
        ' ' + pad(date.getUTCHours()) + ':' + pad(date.getUTCMinutes()) + ' UTC';
}
function releaseStatusLabel(detail) {
    if (detail.draft)
        return 'draft';
    if (detail.prerelease)
        return 'pre-release';
    return 'release';
}
/** Format one page of repository releases as the model-facing text block. */
export function formatReleasesOutput(result, maxChars = GITHUB_RELEASES_MAX_CHARS) {
    if (result.items.length === 0) {
        return 'No releases found for ' + result.owner + '/' + result.repo + ' (page ' + result.page + ').';
    }
    const budget = Math.max(512, maxChars);
    const headerPrefix = 'Releases for ' + result.owner + '/' + result.repo + ' (page ' + result.page + ', ';
    const maxHeaderLen = headerPrefix.length + String(result.items.length).length * 2 + ' of  shown)'.length;
    const blocks = [];
    let used = maxHeaderLen;
    let omitted = 0;
    for (const item of result.items) {
        const label = item.tagName.length > 0 ? item.tagName : (item.name.length > 0 ? item.name : '(untitled)');
        const titleSuffix = item.name.length > 0 && item.name !== label ? ' — ' + item.name : '';
        const status = releaseStatusLabel(item);
        const timeField = item.publishedAt.length > 0
            ? 'published: ' + formatUtcTimestamp(item.publishedAt)
            : 'created: ' + formatUtcTimestamp(item.createdAt);
        const meta = [status, timeField];
        if (item.author.length > 0)
            meta.push('by ' + item.author);
        if (item.assets.length > 0)
            meta.push('assets: ' + item.assets.length);
        const lines = ['- ' + label + titleSuffix + ' (' + meta.join(', ') + ')'];
        if (item.htmlUrl.length > 0)
            lines.push('  URL: ' + item.htmlUrl);
        const summary = item.body.replace(/\s+/g, ' ').trim();
        if (summary.length > 0)
            lines.push('  Notes: ' + safeSlice(summary, 200));
        const block = lines.join('\n');
        if (blocks.length > 0 && used + 2 + block.length > budget) {
            omitted = result.items.length - blocks.length;
            break;
        }
        blocks.push(block);
        used += 2 + block.length;
    }
    const shownText = omitted > 0
        ? String(blocks.length) + ' of ' + String(result.items.length) + ' shown'
        : String(blocks.length) + ' shown';
    const header = headerPrefix + shownText + ')';
    let text = [header, ...blocks].join('\n\n');
    if (text.length > budget) {
        text = safeSlice(text, budget) + '\n\n(Output truncated at character limit.)';
    }
    const footerParts = [];
    if (omitted > 0) {
        footerParts.push(String(omitted) + ' release(s) on this page omitted due to character limit.');
    }
    footerParts.push(result.hasMore
        ? 'More release pages follow: pass page: ' + (result.page + 1) + ' to continue.'
        : 'End of releases.');
    footerParts.push('Use kind="release" with tag="<tagName>" to read full release notes and assets.');
    return text + '\n\n' + footerParts.join(' ');
}
/** Format a single release detail as the model-facing text block. */
export function formatReleaseOutput(detail, maxChars = GITHUB_RELEASE_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    const label = detail.tagName.length > 0 ? detail.tagName : (detail.name.length > 0 ? detail.name : '(untitled)');
    const titleSuffix = detail.name.length > 0 && detail.name !== label ? ': ' + detail.name : '';
    const lines = [
        'Release ' + label + titleSuffix,
        'URL: ' + detail.htmlUrl,
        'Status: ' + releaseStatusLabel(detail) + ' | Author: ' + (detail.author.length > 0 ? detail.author : 'unknown'),
        'Created: ' + formatUtcTimestamp(detail.createdAt) + ' | Published: ' + formatUtcTimestamp(detail.publishedAt),
    ];
    if (detail.assets.length > 0) {
        const shownAssets = detail.assets.slice(0, 30);
        lines.push('Assets (' + detail.assets.length + '):');
        for (const asset of shownAssets) {
            const urlPart = asset.downloadUrl.length > 0 ? ' — ' + asset.downloadUrl : '';
            lines.push('- ' + asset.name + ' (' + asset.size + 'B, downloads: ' + asset.downloadCount + ')' + urlPart);
        }
        if (detail.assets.length > shownAssets.length) {
            lines.push('- ... and ' + (detail.assets.length - shownAssets.length) + ' more asset(s).');
        }
    }
    if (detail.body.length > 0) {
        lines.push('Notes:\n' + detail.body);
    }
    const full = lines.join('\n');
    if (full.length > budget) {
        return safeSlice(full, budget) + '\n\n(Release notes truncated at character limit.)';
    }
    return full;
}
/**
 * Register the github_search tool.
 */
export function applyGithubSearchTool(ctx, service, maxPerPage, timeoutMs) {
    const defaultPerPage = Math.min(GITHUB_SEARCH_DEFAULT_PER_PAGE, maxPerPage);
    ctx.tools.register(defineTool({
        name: 'github_search',
        host: 'independent',
        description: 'Search GitHub repositories, issues/PRs, or code (code search requires GITHUB_TOKEN) by query using native GitHub search syntax. Returns hits with URL, description, author, and counts. Use github_get for full details.',
        parameters: {
            query: { type: 'string', required: true, description: 'The GitHub search query.' },
            kind: { type: 'string', enum: [...SEARCH_KINDS], description: 'Scope: repositories (default), issues (includes pull requests), or code (requires token).' },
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
/**
 * Register the github_get tool.
 */
export function applyGithubGetTool(ctx, service, maxChars, timeoutMs) {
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
    ctx.tools.register(defineTool({
        name: 'github_get',
        host: 'independent',
        description: 'Fetch one GitHub resource: repository metadata (kind repo), issue/PR body (kind issue, requires number), issue/PR comments (kind issue_comments, requires number), decoded file content (kind file, requires path; auto-lists if path is a directory), directory listing (kind dir, optional path), paginated releases list (kind releases, newest first including pre-releases), or one release detail (kind release, optional tag; omits tag for latest stable release).',
        parameters: {
            kind: { type: 'string', required: true, enum: [...GET_KINDS], description: 'repo, issue, issue_comments, file, dir, releases, or release.' },
            owner: { type: 'string', required: true, description: 'Repository owner (user or org).' },
            repo: { type: 'string', required: true, description: 'Repository name.' },
            number: { type: 'number', description: 'Issue or PR number, required for kind issue and issue_comments.' },
            path: { type: 'string', description: 'File or directory path (required for kind file; optional for kind dir, defaults to root).' },
            ref: { type: 'string', description: 'Branch or tag for kind file or dir. Defaults to the default branch.' },
            tag: { type: 'string', description: 'Release tag name for kind release (e.g. v1.2.3). Omit or leave blank to fetch the latest non-prerelease release.' },
            page: { type: 'number', description: '1-based page for kind issue_comments or releases. Defaults to 1.' },
            perPage: { type: 'number', description: 'Items per page for kind issue_comments (1-50, defaults to 20) or releases (1-50, defaults to 10).' },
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
                            items: {
                                type: 'array',
                                required: true,
                                items: releaseSchema,
                            },
                        },
                    },
                    release: releaseSchema,
                },
            },
            render: (_args, value) => [{ type: 'text', text: renderGetOutput(value) }],
        },
        timeoutMs,
        isConcurrencySafe: () => true,
        async execute(args, exec) {
            try {
                const input = parseGetArgs(args);
                if (input.kind === 'repo') {
                    const repo = await service.repo({ owner: input.owner, repo: input.repo }, exec.signal);
                    return { kind: input.kind, repo: { ...repo, topics: [...repo.topics] } };
                }
                if (input.kind === 'issue') {
                    const issue = await service.issue({ owner: input.owner, repo: input.repo, number: input.number }, exec.signal);
                    return { kind: input.kind, issue: { ...issue, labels: [...issue.labels] } };
                }
                if (input.kind === 'issue_comments') {
                    const comments = await service.issueComments({ owner: input.owner, repo: input.repo, number: input.number, page: input.page ?? 1, perPage: input.perPage ?? 20 }, exec.signal);
                    return { kind: input.kind, issueComments: { ...comments, items: [...comments.items] } };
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
                return { kind: 'file', file: githubFileOutput(content, maxChars) };
            }
            catch (error) {
                rethrowGithubToolError(error);
            }
        },
        presentCall: (args) => ({ card: 'generic', title: args.kind + ' ' + args.owner + '/' + args.repo, kind: 'read', rawInput: args.kind + ' ' + args.owner + '/' + args.repo }),
        presentResult: (_args, _result) => undefined,
    }));
}
/** Render the discriminated github_get output value. */
function renderGetOutput(value) {
    switch (value.kind) {
        case 'repo': return formatRepoOutput(value.repo);
        case 'issue': return formatIssueOutput(value.issue);
        case 'issue_comments': return formatIssueCommentsOutput(value.issueComments);
        case 'releases': return formatReleasesOutput(value.releases);
        case 'release': return formatReleaseOutput(value.release);
        case 'dir': return formatDirOutput(value.dir);
        default: return formatFileOutput(value.file);
    }
}
//# sourceMappingURL=tools.js.map