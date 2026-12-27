/**
 * The model-facing github_search and github_get tools, bounded at the
 * value/render level for files, diffs, comments, commits, trees, and releases.
 */
import { ToolArgsError, defineTool } from '@deepseek-ai/dsh-tools';
import { normalizeGitRef, normalizeReleaseTag, normalizeRepoPath, parseGithubUrl, safeSlice } from "./provider.js";
import { GithubError } from "./types.js";
export { safeSlice };
/**
 * Resolve the host HarnessError base class from dsh-tools' own ToolArgsError
 * prototype without adding a hard dependency on @deepseek-ai/dsh-error or
 * @deepseek-ai/dsh-llm (preserving 0.1.x-0.4.x single-package compatibility).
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
/** Default cap on PR detail / files / review comments / commits / compare / tree text one call returns. */
export const GITHUB_DIFF_MAX_CHARS = 60_000;
/** Default page size for paginated PR files / review comments / commits calls. */
export const GITHUB_LIST_DEFAULT_PER_PAGE = 20;
/** Accepted GitHub owner and repository name characters. */
const NAME_PATTERN = new RegExp('^[A-Za-z0-9_.-]+$');
/** The search scopes github_search accepts. */
const SEARCH_KINDS = ['repositories', 'issues', 'code'];
/** Accepted search sort directions. */
const SEARCH_ORDERS = ['desc', 'asc'];
/** The kinds github_get accepts. */
const GET_KINDS = [
    'repo',
    'issue',
    'issue_comments',
    'pr',
    'pr_files',
    'pr_review_comments',
    'commits',
    'commit',
    'compare',
    'tree',
    'file',
    'dir',
    'releases',
    'release',
];
function assertCleanPath(rawPath) {
    return normalizeRepoPath(rawPath);
}
/**
 * Validate github_search arguments: a non-blank query, a known scope,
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
    if (!Number.isInteger(page) || page < 1)
        throw new GithubError('page must be a positive integer', 'GITHUB_BAD_REQUEST');
    if (!Number.isInteger(perPage) || perPage < 1)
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
/**
 * Validate github_get arguments: optional URL shortcut, the kind, owner/repo
 * names, and the kind-specific fields.
 */
export function parseGetArgs(args, urlOptions) {
    const fromUrl = args.url !== undefined && args.url.trim().length > 0 ? parseGithubUrl(args.url, urlOptions) : undefined;
    const rawKind = args.kind !== undefined && args.kind.trim().length > 0 ? args.kind.trim() : fromUrl?.kind;
    if (rawKind === undefined || !GET_KINDS.includes(rawKind)) {
        throw new GithubError('kind must be one of ' + GET_KINDS.join(', '), 'GITHUB_BAD_REQUEST');
    }
    const kind = rawKind;
    const owner = (args.owner !== undefined && args.owner.trim().length > 0 ? args.owner : (fromUrl?.owner ?? '')).trim();
    const repo = (args.repo !== undefined && args.repo.trim().length > 0 ? args.repo : (fromUrl?.repo ?? '')).trim();
    if (owner.length === 0)
        throw new GithubError('owner must be a non-empty string', 'GITHUB_BAD_REQUEST');
    if (repo.length === 0)
        throw new GithubError('repo must be a non-empty string', 'GITHUB_BAD_REQUEST');
    if (!NAME_PATTERN.test(owner) || owner === '.' || owner === '..')
        throw new GithubError('owner must contain only letters, digits, dots, dashes, and underscores ("." and ".." are forbidden)', 'GITHUB_BAD_REQUEST');
    if (!NAME_PATTERN.test(repo) || repo === '.' || repo === '..')
        throw new GithubError('repo must contain only letters, digits, dots, dashes, and underscores ("." and ".." are forbidden)', 'GITHUB_BAD_REQUEST');
    const number = args.number ?? fromUrl?.number;
    const rawRef = args.ref !== undefined && args.ref.trim().length > 0 ? args.ref.trim() : fromUrl?.ref;
    const rawPath = args.path !== undefined ? args.path : fromUrl?.path;
    const rawTag = args.tag !== undefined && args.tag.trim().length > 0 ? args.tag.trim() : fromUrl?.tag;
    const rawBase = args.base !== undefined && args.base.trim().length > 0 ? args.base.trim() : fromUrl?.base;
    const rawHead = args.head !== undefined && args.head.trim().length > 0 ? args.head.trim() : fromUrl?.head;
    if (kind === 'issue' || kind === 'pr') {
        if (number === undefined || !Number.isInteger(number) || number < 1) {
            throw new GithubError('number must be a positive integer for kind ' + kind, 'GITHUB_BAD_REQUEST');
        }
        return { kind, owner, repo, number };
    }
    if (kind === 'issue_comments' || kind === 'pr_review_comments') {
        if (number === undefined || !Number.isInteger(number) || number < 1) {
            throw new GithubError('number must be a positive integer for kind ' + kind, 'GITHUB_BAD_REQUEST');
        }
        const page = args.page ?? 1;
        const perPage = args.perPage ?? GITHUB_LIST_DEFAULT_PER_PAGE;
        if (!Number.isInteger(page) || page < 1)
            throw new GithubError('page must be a positive integer', 'GITHUB_BAD_REQUEST');
        if (!Number.isInteger(perPage) || perPage < 1 || perPage > 50)
            throw new GithubError('perPage must be an integer between 1 and 50', 'GITHUB_BAD_REQUEST');
        return { kind, owner, repo, number, page, perPage };
    }
    if (kind === 'pr_files') {
        if (number === undefined || !Number.isInteger(number) || number < 1) {
            throw new GithubError('number must be a positive integer for kind pr_files', 'GITHUB_BAD_REQUEST');
        }
        const page = args.page ?? 1;
        const perPage = args.perPage ?? GITHUB_LIST_DEFAULT_PER_PAGE;
        if (!Number.isInteger(page) || page < 1)
            throw new GithubError('page must be a positive integer', 'GITHUB_BAD_REQUEST');
        if (!Number.isInteger(perPage) || perPage < 1 || perPage > 50)
            throw new GithubError('perPage must be an integer between 1 and 50', 'GITHUB_BAD_REQUEST');
        const path = rawPath === undefined || rawPath.trim().length === 0 ? undefined : assertCleanPath(rawPath);
        return { kind, owner, repo, number, page, perPage, ...(path === undefined || path.length === 0 ? {} : { path }) };
    }
    if (kind === 'commits') {
        const page = args.page ?? 1;
        const perPage = args.perPage ?? GITHUB_LIST_DEFAULT_PER_PAGE;
        if (!Number.isInteger(page) || page < 1)
            throw new GithubError('page must be a positive integer', 'GITHUB_BAD_REQUEST');
        if (!Number.isInteger(perPage) || perPage < 1 || perPage > 50)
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
    if (kind === 'tree') {
        const ref = rawRef === undefined ? undefined : normalizeGitRef(rawRef, 'ref');
        const path = rawPath === undefined || rawPath.trim().length === 0 ? undefined : assertCleanPath(rawPath);
        if (args.maxDepth !== undefined && (!Number.isInteger(args.maxDepth) || args.maxDepth < 1 || args.maxDepth > 20)) {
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
        if (!Number.isInteger(page) || page < 1)
            throw new GithubError('page must be a positive integer', 'GITHUB_BAD_REQUEST');
        if (!Number.isInteger(perPage) || perPage < 1 || perPage > 50)
            throw new GithubError('perPage must be an integer between 1 and 50', 'GITHUB_BAD_REQUEST');
        return { kind, owner, repo, page, perPage };
    }
    if (kind === 'release') {
        if (rawTag === undefined || rawTag.length === 0) {
            return { kind, owner, repo };
        }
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
        const startLine = args.startLine ?? fromUrl?.startLine;
        const endLine = args.endLine ?? (args.startLine !== undefined ? undefined : fromUrl?.endLine);
        if (startLine !== undefined && (!Number.isInteger(startLine) || startLine < 1)) {
            throw new GithubError('startLine must be a positive integer', 'GITHUB_BAD_REQUEST');
        }
        if (endLine !== undefined && (!Number.isInteger(endLine) || endLine < 1)) {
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
/**
 * Bound the file content at the value level, supporting optional 1-based
 * `[startLine, endLine]` slicing and marking any character truncation.
 */
export function githubFileOutput(file, maxChars, startLine, endLine) {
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
    const hasLineRange = startLine !== undefined || endLine !== undefined;
    if (hasLineRange) {
        const allLines = file.content.length === 0 ? [] : file.content.split(/\r?\n/);
        const totalLines = allLines.length;
        const from = Math.max(1, startLine ?? 1);
        const to = Math.min(totalLines, endLine ?? totalLines);
        const numbered = [];
        if (from <= to && totalLines > 0) {
            for (let lineNo = from; lineNo <= to; lineNo++) {
                numbered.push('L' + String(lineNo) + ': ' + (allLines[lineNo - 1] ?? ''));
            }
        }
        const joined = numbered.join('\n');
        const truncated = joined.length > maxChars;
        return {
            path: file.path,
            htmlUrl: file.htmlUrl,
            size: file.size,
            truncated,
            content: truncated ? safeSlice(joined, maxChars) : joined,
            startLine: from,
            endLine: from <= to ? to : from - 1,
            totalLines,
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
    const lineInfo = output.totalLines !== undefined && output.startLine !== undefined && output.endLine !== undefined
        ? (output.endLine >= output.startLine
            ? ', lines ' + String(output.startLine) + '-' + String(output.endLine) + ' of ' + String(output.totalLines)
            : ', lines empty (total ' + String(output.totalLines) + ')')
        : '';
    const header = 'File ' + output.path + ' (' + output.size + ' bytes' + lineInfo + ')\nURL: ' + output.htmlUrl;
    const notice = output.truncated ? '\n\n(Content truncated. Use startLine/endLine to read specific line ranges.)' : '';
    return header + '\n\n' + output.content + notice;
}
function renderDiffFileBlocks(files, budget) {
    if (files.length === 0)
        return { text: '(No changed files)', omittedFiles: 0 };
    const blocks = [];
    let used = 0;
    let omittedFiles = 0;
    const perFilePatchCap = Math.max(800, Math.floor(budget / Math.min(files.length, 6)));
    for (const f of files) {
        const renamePart = f.previousFilename !== undefined ? ' (from ' + f.previousFilename + ')' : '';
        const head = '### ' + f.filename + renamePart + ' [' + f.status + ', +' + String(f.additions) + '/-' + String(f.deletions) + ']';
        let body = '';
        if (f.patchOmittedReason !== undefined) {
            body = '(patch omitted: ' + f.patchOmittedReason + ')';
        }
        else if (f.patch !== undefined) {
            const remaining = Math.max(0, budget - used - head.length - 64);
            const cap = Math.min(perFilePatchCap, remaining);
            if (cap < 120 && blocks.length > 0) {
                omittedFiles = files.length - blocks.length;
                break;
            }
            const patchText = f.patch.length > Math.max(120, cap)
                ? safeSlice(f.patch, Math.max(120, cap)) + '\n... (patch truncated)'
                : f.patch;
            body = '```diff\n' + patchText + '\n```';
        }
        else {
            body = '(no text patch)';
        }
        const block = head + '\n' + body;
        if (blocks.length > 0 && used + block.length + 2 > budget) {
            omittedFiles = files.length - blocks.length;
            break;
        }
        blocks.push(block);
        used += block.length + 2;
    }
    return { text: blocks.join('\n\n'), omittedFiles };
}
/** Format a pull request detail as the model-facing text block. */
export function formatPrOutput(detail, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    const statusTag = detail.merged ? 'merged' : (detail.draft ? detail.state + ' (draft)' : detail.state);
    const lines = [
        'Pull request #' + String(detail.number) + ': ' + detail.title,
        'URL: ' + detail.htmlUrl,
        'State: ' + statusTag + (detail.mergeableState.length > 0 ? ' (mergeable: ' + detail.mergeableState + ')' : '') + ' | Author: ' + detail.author,
        'Branches: ' + detail.headRef + ' (' + detail.headSha.slice(0, 7) + ') -> ' + detail.baseRef + ' (' + detail.baseSha.slice(0, 7) + ')',
        'Diff: +' + String(detail.additions) + '/-' + String(detail.deletions) + ' across ' + String(detail.changedFiles) + ' file(s), ' + String(detail.commits) + ' commit(s)',
        'Discussion: ' + String(detail.comments) + ' issue comment(s), ' + String(detail.reviewComments) + ' inline review comment(s)',
        'Created: ' + formatUtcTimestamp(detail.createdAt) + ' | Updated: ' + formatUtcTimestamp(detail.updatedAt) +
            (detail.mergedAt.length > 0 ? ' | Merged: ' + formatUtcTimestamp(detail.mergedAt) : ''),
    ];
    if (detail.labels.length > 0)
        lines.push('Labels: ' + detail.labels.join(', '));
    if (detail.body.length > 0)
        lines.push('Body:\n' + detail.body);
    const full = lines.join('\n');
    if (full.length > budget) {
        return safeSlice(full, budget) + '\n\n(Pull request body truncated at character limit.)';
    }
    return full;
}
/** Format paginated pull request files & bounded patches. */
export function formatPrFilesOutput(result, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    if (result.items.length === 0) {
        return 'No changed files matched for ' + result.owner + '/' + result.repo + '#' + String(result.number) + ' (page ' + String(result.page) + ').';
    }
    const header = 'PR files for ' + result.owner + '/' + result.repo + '#' + String(result.number) +
        ' (page ' + String(result.page) + ', ' + String(result.items.length) + ' file(s))';
    const rendered = renderDiffFileBlocks(result.items, Math.max(512, budget - header.length - 180));
    const footerParts = [];
    if (rendered.omittedFiles > 0) {
        footerParts.push(String(rendered.omittedFiles) + ' file(s) on this page omitted due to character limit (pass path prefix to narrow).');
    }
    footerParts.push(result.hasMore ? 'More file pages follow: pass page: ' + String(result.page + 1) + ' to continue.' : 'End of PR files.');
    return header + '\n\n' + rendered.text + '\n\n' + footerParts.join(' ');
}
/** Format paginated pull request inline review comments. */
export function formatPrReviewCommentsOutput(result, maxChars = GITHUB_COMMENTS_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    if (result.items.length === 0) {
        return 'No inline review comments on ' + result.owner + '/' + result.repo + '#' + String(result.number) + ' (page ' + String(result.page) + ').';
    }
    const header = 'PR inline review comments for ' + result.owner + '/' + result.repo + '#' + String(result.number) +
        ' (page ' + String(result.page) + ', ' + String(result.items.length) + ' shown)';
    const blocks = result.items.map((c, idx) => {
        const linePart = c.line !== undefined ? ':' + String(c.line) : (c.originalLine !== undefined ? ':~' + String(c.originalLine) : '');
        const reactions = c.reactionsTotal > 0 ? ', reactions: ' + String(c.reactionsTotal) : '';
        const replyTag = c.inReplyToId !== undefined ? ', reply-to #' + String(c.inReplyToId) : '';
        const hunkLines = c.diffHunk.length > 0 ? c.diffHunk.split(/\r?\n/).slice(-4).join('\n') : '';
        const hunkPart = hunkLines.length > 0 ? '\n```diff\n' + safeSlice(hunkLines, 320) + '\n```' : '';
        return '### #' + String((result.page - 1) * result.perPage + idx + 1) + ' ' + c.author + ' on `' + c.path + linePart + '` (' + c.createdAt.slice(0, 10) + reactions + replyTag + ')\nURL: ' + c.htmlUrl + hunkPart + '\n' + c.body;
    });
    let text = [header, ...blocks].join('\n\n');
    if (text.length > budget) {
        text = safeSlice(text, budget) + '\n\n(Output truncated at character limit.)';
    }
    const footer = result.hasMore ? 'More review comment pages follow: pass page: ' + String(result.page + 1) + ' to continue.' : 'End of review comments.';
    return text + '\n\n' + footer;
}
/** Format paginated commit history. */
export function formatCommitsOutput(result, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    if (result.items.length === 0) {
        return 'No commits found for ' + result.owner + '/' + result.repo + ' (page ' + String(result.page) + ').';
    }
    const scopeParts = [];
    if (result.ref !== undefined)
        scopeParts.push('ref ' + result.ref);
    if (result.path !== undefined)
        scopeParts.push('path ' + result.path);
    const scope = scopeParts.length > 0 ? ' [' + scopeParts.join(', ') + ']' : '';
    const header = 'Commits for ' + result.owner + '/' + result.repo + scope + ' (page ' + String(result.page) + ', ' + String(result.items.length) + ' shown)';
    const lines = result.items.map(c => {
        const firstLine = (c.message.split(/\r?\n/)[0] ?? '').trim();
        const datePart = c.authorDate.length > 0 ? formatUtcTimestamp(c.authorDate) : 'unknown';
        return '- `' + c.sha.slice(0, 7) + '` ' + safeSlice(firstLine, 140) + ' — by ' + (c.author || 'unknown') + ', ' + datePart + (c.htmlUrl.length > 0 ? ' (' + c.htmlUrl + ')' : '');
    });
    let text = header + '\n\n' + lines.join('\n');
    if (text.length > budget) {
        text = safeSlice(text, budget) + '\n\n(Output truncated at character limit.)';
    }
    const footer = result.hasMore ? 'More commit pages follow: pass page: ' + String(result.page + 1) + ' to continue.' : 'End of commits.';
    return text + '\n\n' + footer;
}
/** Format a single commit's detail and changed files. */
export function formatCommitDetailOutput(detail, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    const headerLines = [
        'Commit ' + detail.sha,
        'URL: ' + detail.htmlUrl,
        'Author: ' + (detail.author || 'unknown') + ' | Date: ' + formatUtcTimestamp(detail.authorDate),
        'Stats: +' + String(detail.additions) + '/-' + String(detail.deletions) + ' (' + String(detail.total) + ' changes across ' + String(detail.files.length) + ' file(s))',
    ];
    if (detail.parents.length > 0) {
        headerLines.push('Parents: ' + detail.parents.map(p => p.slice(0, 7)).join(', '));
    }
    if (detail.message.length > 0) {
        headerLines.push('Message:\n' + safeSlice(detail.message, 2000));
    }
    const head = headerLines.join('\n');
    const rendered = renderDiffFileBlocks(detail.files, Math.max(512, budget - head.length - 120));
    const notice = rendered.omittedFiles > 0 ? '\n\n(' + String(rendered.omittedFiles) + ' file(s) omitted due to character limit.)' : '';
    return head + '\n\n' + rendered.text + notice;
}
/** Format a branch/tag comparison (`base...head`). */
export function formatCompareOutput(result, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    const headerLines = [
        'Compare ' + result.owner + '/' + result.repo + ': ' + result.base + '...' + result.head,
        'URL: ' + result.htmlUrl,
        'Status: ' + (result.status || 'unknown') + ' | Ahead: ' + String(result.aheadBy) + ' | Behind: ' + String(result.behindBy) +
            ' | Commits: ' + String(result.totalCommits) + ' | Changed files: ' + String(result.files.length),
    ];
    if (result.commits.length > 0) {
        const shownCommits = result.commits.slice(0, 30);
        headerLines.push('Commits (' + String(result.commits.length) + '):');
        for (const c of shownCommits) {
            const firstLine = (c.message.split(/\r?\n/)[0] ?? '').trim();
            headerLines.push('- `' + c.sha.slice(0, 7) + '` ' + safeSlice(firstLine, 120) + ' (' + (c.author || 'unknown') + ')');
        }
        if (result.commits.length > shownCommits.length) {
            headerLines.push('- ... and ' + String(result.commits.length - shownCommits.length) + ' more commit(s).');
        }
    }
    const head = headerLines.join('\n');
    const rendered = renderDiffFileBlocks(result.files, Math.max(512, budget - head.length - 120));
    const notice = rendered.omittedFiles > 0 ? '\n\n(' + String(rendered.omittedFiles) + ' file(s) omitted due to character limit.)' : '';
    return head + '\n\n' + rendered.text + notice;
}
/** Format a recursive Git tree listing with strict character budget. */
export function formatTreeOutput(result, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    const header = 'Tree ' + result.owner + '/' + result.repo + '@' + result.ref +
        ' (' + String(result.entries.length) + ' entries' + (result.truncated ? ', truncated by GitHub' : '') + ')\nURL: ' + result.htmlUrl;
    if (result.entries.length === 0)
        return header + '\n\n(Empty tree)';
    const lines = [];
    let used = header.length + 120;
    let omitted = 0;
    for (const e of result.entries) {
        const tag = e.type === 'tree' ? '[dir]' : e.type === 'blob' ? '[file ' + String(e.size) + 'B]' : '[' + e.type + ']';
        const line = '- ' + tag + ' ' + e.path;
        if (lines.length > 0 && used + line.length + 1 > budget) {
            omitted = result.entries.length - lines.length;
            break;
        }
        lines.push(line);
        used += line.length + 1;
    }
    const footer = omitted > 0
        ? '\n\n(' + String(omitted) + ' entries omitted due to character limit; pass path or maxDepth to narrow.)'
        : '';
    return header + '\n\n' + lines.join('\n') + footer;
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
/**
 * Register the github_get tool.
 */
export function applyGithubGetTool(ctx, service, maxChars, timeoutMs, allowedUrlHosts) {
    const urlOptions = allowedUrlHosts !== undefined && allowedUrlHosts.length > 0 ? { allowedHosts: allowedUrlHosts } : undefined;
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
    ctx.tools.register(defineTool({
        name: 'github_get',
        host: 'independent',
        description: 'Fetch one GitHub resource by kind+owner+repo (or shortcut url): repo, issue, issue_comments, pr, pr_files (paginated diff with lockfile/binary skip), pr_review_comments (inline code review comments), commits, commit, compare (base...head), tree (recursive repo skeleton), file (supports startLine/endLine & raw fallback up to 5MB), dir, releases, or release.',
        parameters: {
            kind: { type: 'string', enum: [...GET_KINDS], description: 'Resource kind (required unless inferred from url): repo, issue, issue_comments, pr, pr_files, pr_review_comments, commits, commit, compare, tree, file, dir, releases, or release.' },
            url: { type: 'string', description: 'Optional GitHub web URL (e.g. https://github.com/owner/repo/pull/12 or blob URL with #L10-L25) to auto-fill kind, owner, repo, number, ref, path, startLine/endLine, base/head, or tag.' },
            owner: { type: 'string', description: 'Repository owner (required unless url is given).' },
            repo: { type: 'string', description: 'Repository name (required unless url is given).' },
            number: { type: 'number', description: 'Issue or PR number (for issue, issue_comments, pr, pr_files, pr_review_comments).' },
            path: { type: 'string', description: 'File/dir path (for file, dir) or path prefix filter (for pr_files, commits, tree).' },
            ref: { type: 'string', description: 'Branch, tag, or commit SHA (for file, dir, commits, commit, tree).' },
            tag: { type: 'string', description: 'Release tag name for kind release (omit for latest non-prerelease release).' },
            base: { type: 'string', description: 'Base branch/tag/SHA for kind compare.' },
            head: { type: 'string', description: 'Head branch/tag/SHA for kind compare.' },
            startLine: { type: 'number', description: 'Optional 1-based start line for kind file.' },
            endLine: { type: 'number', description: 'Optional 1-based end line (inclusive) for kind file.' },
            maxDepth: { type: 'number', description: 'Optional max relative path depth (1-20) for kind tree.' },
            author: { type: 'string', description: 'Optional author login/email filter for kind commits.' },
            since: { type: 'string', description: 'Optional ISO-8601 start timestamp filter for kind commits.' },
            until: { type: 'string', description: 'Optional ISO-8601 end timestamp filter for kind commits.' },
            page: { type: 'number', description: '1-based page for paginated kinds (issue_comments, pr_files, pr_review_comments, commits, releases). Defaults to 1.' },
            perPage: { type: 'number', description: 'Items per page (1-50; defaults to 20, or 10 for releases).' },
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
                const input = parseGetArgs(args, urlOptions);
                if (input.kind === 'repo') {
                    const repo = await service.repo({ owner: input.owner, repo: input.repo }, exec.signal);
                    return { kind: input.kind, repo: { ...repo, topics: [...repo.topics] } };
                }
                if (input.kind === 'issue') {
                    const issue = await service.issue({ owner: input.owner, repo: input.repo, number: input.number }, exec.signal);
                    return { kind: input.kind, issue: { ...issue, labels: [...issue.labels] } };
                }
                if (input.kind === 'issue_comments') {
                    const comments = await service.issueComments({ owner: input.owner, repo: input.repo, number: input.number, page: input.page ?? 1, perPage: input.perPage ?? GITHUB_LIST_DEFAULT_PER_PAGE }, exec.signal);
                    return { kind: input.kind, issueComments: { ...comments, items: [...comments.items] } };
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
                if (input.kind === 'pr_review_comments') {
                    const prReviewComments = await service.prReviewComments({ owner: input.owner, repo: input.repo, number: input.number, page: input.page ?? 1, perPage: input.perPage ?? GITHUB_LIST_DEFAULT_PER_PAGE }, exec.signal);
                    return { kind: input.kind, prReviewComments: { ...prReviewComments, items: [...prReviewComments.items] } };
                }
                if (input.kind === 'commits') {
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
                if (input.kind === 'commit') {
                    const commit = await service.commit({ owner: input.owner, repo: input.repo, ref: input.ref }, exec.signal);
                    return { kind: input.kind, commit: { ...commit, parents: [...commit.parents], files: [...commit.files] } };
                }
                if (input.kind === 'compare') {
                    const compare = await service.compare({ owner: input.owner, repo: input.repo, base: input.base, head: input.head }, exec.signal);
                    return { kind: input.kind, compare: { ...compare, commits: [...compare.commits], files: [...compare.files] } };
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
        presentCall: (args) => {
            const label = args.url !== undefined && args.url.trim().length > 0
                ? (args.kind !== undefined ? args.kind + ' ' : '') + args.url.trim()
                : (args.kind ?? 'get') + ' ' + (args.owner ?? '') + '/' + (args.repo ?? '');
            return { card: 'generic', title: label, kind: 'read', rawInput: label };
        },
        presentResult: (_args, _result) => undefined,
    }));
}
/** Render the discriminated github_get output value. */
function renderGetOutput(value) {
    switch (value.kind) {
        case 'repo': return formatRepoOutput(value.repo);
        case 'issue': return formatIssueOutput(value.issue);
        case 'issue_comments': return formatIssueCommentsOutput(value.issueComments);
        case 'pr': return formatPrOutput(value.pr);
        case 'pr_files': return formatPrFilesOutput(value.prFiles);
        case 'pr_review_comments': return formatPrReviewCommentsOutput(value.prReviewComments);
        case 'commits': return formatCommitsOutput(value.commits);
        case 'commit': return formatCommitDetailOutput(value.commit);
        case 'compare': return formatCompareOutput(value.compare);
        case 'tree': return formatTreeOutput(value.tree);
        case 'releases': return formatReleasesOutput(value.releases);
        case 'release': return formatReleaseOutput(value.release);
        case 'dir': return formatDirOutput(value.dir);
        default: return formatFileOutput(value.file);
    }
}
//# sourceMappingURL=tools.js.map