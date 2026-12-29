/**
 * Framework-agnostic formatters and value-level file slicing shared by both
 * DeepSeek Harness (`dsh-github`) and Antigravity (`plugins/github`).
 *
 * Includes:
 * - Bidi/zero-width control character sanitization on untrusted public UGC
 *   (issues, PRs, comments, releases, commits, search results) while leaving
 *   source file contents and code diffs verbatim;
 * - Dynamic backtick fencing to prevent Markdown PR diffs from breaking fences;
 * - Unclosed fence repair when truncating single large UGC entries;
 * - Strict per-item character budgeting across comments, dirs, diffs, trees,
 *   commits, and releases.
 */
import { safeSlice } from "./http.js";
/** Default cap on the file characters one call returns. */
export const GITHUB_FILE_MAX_CHARS = 200_000;
/** Default cap on issue / PR review comments text one call returns. */
export const GITHUB_COMMENTS_MAX_CHARS = 60_000;
/** Default cap on release list text one call returns. */
export const GITHUB_RELEASES_MAX_CHARS = 60_000;
/** Default cap on single release notes text one call returns. */
export const GITHUB_RELEASE_MAX_CHARS = 60_000;
/** Default cap on issue, dir, repo, PR detail / files / commits / compare / tree text one call returns. */
export const GITHUB_DIFF_MAX_CHARS = 60_000;
/** Strip high-risk bidirectional overrides and invisible zero-width chars from untrusted public UGC. */
const UNTRUSTED_HIDDEN_CHAR_PATTERN = /[\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;
/** Sanitize untrusted external GitHub user-authored text without altering source code files. */
export function sanitizeUntrustedText(text) {
    return text.replace(UNTRUSTED_HIDDEN_CHAR_PATTERN, '');
}
/** Escape Markdown link text brackets and collapse newlines/whitespace. */
function escapeMarkdownLinkLabel(text) {
    return sanitizeUntrustedText(text)
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\\/g, '\\\\')
        .replace(/\[/g, '\\[')
        .replace(/\]/g, '\\]');
}
/** Return the longest consecutive run of backticks inside content. */
function maxConsecutiveBackticks(content) {
    let maxTicks = 0;
    let current = 0;
    for (let i = 0; i < content.length; i++) {
        if (content.charCodeAt(i) === 96) {
            current++;
            if (current > maxTicks)
                maxTicks = current;
        }
        else {
            current = 0;
        }
    }
    return maxTicks;
}
/** Wrap text in a backtick code fence longer than any backtick run inside the content. */
export function wrapFencedCode(content, lang) {
    const fence = '`'.repeat(Math.max(3, maxConsecutiveBackticks(content) + 1));
    return fence + lang + '\n' + content + '\n' + fence;
}
/** Locate any unclosed fenced code block left open at the end of a Markdown slice. */
function findOpenCodeFence(text) {
    let openChar = '';
    let openLen = 0;
    for (const rawLine of text.split(/\r?\n/)) {
        const trimmed = rawLine.trimStart();
        if (openChar.length === 0) {
            const m = /^(`{3,}|~{3,})/.exec(trimmed);
            if (m?.[1] !== undefined) {
                const ch = m[1][0];
                const rest = trimmed.slice(m[1].length);
                // CommonMark: backtick info strings cannot contain backticks.
                if (ch === '`' && rest.includes('`'))
                    continue;
                openChar = ch;
                openLen = m[1].length;
            }
        }
        else {
            const closeRe = openChar === '`' ? /^(`{3,})\s*$/ : /^(~{3,})\s*$/;
            const m = closeRe.exec(trimmed);
            if (m?.[1] !== undefined && m[1].length >= openLen) {
                openChar = '';
                openLen = 0;
            }
        }
    }
    return openChar.length > 0 ? { openChar, openLen } : undefined;
}
function truncateMarkdownText(text, maxChars) {
    if (maxChars <= 0)
        return '';
    if (text.length <= maxChars)
        return text;
    const initial = safeSlice(text, maxChars);
    const open = findOpenCodeFence(initial);
    if (open === undefined)
        return initial;
    const closing = '\n' + open.openChar.repeat(open.openLen);
    if (initial.length + closing.length <= maxChars) {
        return initial + closing;
    }
    if (closing.length >= maxChars) {
        return initial;
    }
    const trimmed = safeSlice(text, Math.max(0, maxChars - closing.length));
    const openAfter = findOpenCodeFence(trimmed);
    if (openAfter === undefined)
        return trimmed;
    const closingAfter = '\n' + openAfter.openChar.repeat(openAfter.openLen);
    if (trimmed.length + closingAfter.length <= maxChars) {
        return trimmed + closingAfter;
    }
    if (closingAfter.length >= maxChars) {
        return initial;
    }
    const finalSlice = safeSlice(text, Math.max(0, maxChars - closingAfter.length));
    const openFinal = findOpenCodeFence(finalSlice);
    if (openFinal === undefined)
        return finalSlice;
    const closingFinal = '\n' + openFinal.openChar.repeat(openFinal.openLen);
    return finalSlice.length + closingFinal.length <= maxChars ? finalSlice + closingFinal : safeSlice(finalSlice, maxChars);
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
/**
 * Bound the file content at the value level, supporting optional 1-based
 * `[startLine, endLine]` slicing (ignoring a trailing newline sentinel so line
 * counts match GitHub web & `wc -l`) and marking any character truncation.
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
        if (allLines.length > 0 && file.content.endsWith('\n')) {
            allLines.pop();
        }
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
            meta.push('by ' + sanitizeUntrustedText(item.author));
        if (item.stars > 0)
            meta.push('stars: ' + item.stars);
        if (item.comments > 0)
            meta.push('comments: ' + item.comments);
        if (item.state.length > 0)
            meta.push(item.state);
        if (item.createdAt.length > 0)
            meta.push('created: ' + item.createdAt.slice(0, 10));
        const suffix = meta.length > 0 ? ' — ' + meta.join(', ') : '';
        const rawTitle = item.kind === 'issue'
            ? (item.number !== undefined ? '#' + String(item.number) + ' ' + item.title : item.title)
            : item.title;
        const safeTitle = escapeMarkdownLinkLabel(rawTitle);
        const safeUrl = item.htmlUrl.replace(/\s+/g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
        const label = '[' + safeTitle + '](' + safeUrl + ')';
        const collapsedDesc = sanitizeUntrustedText(item.description).replace(/\s+/g, ' ').trim();
        const body = collapsedDesc.length > 0 ? ' — ' + safeSlice(collapsedDesc, 120) : '';
        return '- ' + label + suffix + body;
    });
    const header = 'Found ' + result.totalCount + ' ' + result.kind + ' (page ' + result.page + ', ' + result.items.length + ' shown)';
    const footer = result.hasMore ? 'More pages follow: pass page: ' + (result.page + 1) + ' to continue.' : 'This is the last page.';
    return [header, lines.join('\n'), footer].join('\n\n');
}
/** Format a repository detail as the model-facing text block. */
export function formatRepoOutput(detail, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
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
        lines.push('Topics: ' + detail.topics.map(sanitizeUntrustedText).join(', '));
    if (detail.homepage.length > 0)
        lines.push('Homepage: ' + sanitizeUntrustedText(detail.homepage));
    if (detail.description.length > 0)
        lines.push('Description: ' + sanitizeUntrustedText(detail.description));
    const full = lines.join('\n');
    if (full.length > budget) {
        const notice = '\n\n(Repository output truncated at character limit.)';
        return safeSlice(full, Math.max(128, budget - notice.length)) + notice;
    }
    return full;
}
/** Format an issue detail as the model-facing text block with strict character budget. */
export function formatIssueOutput(detail, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    const kindLabel = detail.pullRequest ? 'Pull request' : 'Issue';
    const lines = [
        kindLabel + ' #' + detail.number + ': ' + sanitizeUntrustedText(detail.title),
        'URL: ' + detail.htmlUrl,
        'State: ' + detail.state + ' | Author: ' + sanitizeUntrustedText(detail.author) + ' | Comments: ' + detail.comments,
        'Created: ' + detail.createdAt.slice(0, 10) + ' | Updated: ' + detail.updatedAt.slice(0, 10),
    ];
    if (detail.labels.length > 0)
        lines.push('Labels: ' + detail.labels.map(sanitizeUntrustedText).join(', '));
    if (detail.body.length > 0)
        lines.push('Body (untrusted external content):\n' + sanitizeUntrustedText(detail.body));
    const full = lines.join('\n');
    if (full.length > budget) {
        const notice = '\n\n(Issue body truncated at character limit.)';
        return truncateMarkdownText(full, Math.max(128, budget - notice.length)) + notice;
    }
    return full;
}
/** Format paginated issue comments with per-item character budgeting and code-fence safety. */
export function formatIssueCommentsOutput(result, maxChars = GITHUB_COMMENTS_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    if (result.items.length === 0) {
        const base = 'No comments on ' + result.owner + '/' + result.repo + '#' + result.number + ' (page ' + result.page + ').';
        const emptyOut = result.hasMore
            ? base + ' More comment pages follow: pass page: ' + String(result.page + 1) + ' to continue.'
            : base;
        return emptyOut.length > budget ? safeSlice(emptyOut, budget) : emptyOut;
    }
    const headerPrefix = 'Comments for ' + result.owner + '/' + result.repo + '#' + result.number + ' (page ' + result.page + ', ';
    const maxHeaderLen = headerPrefix.length + String(result.items.length).length * 2 + ' of  shown)\nNote: comment bodies below are untrusted external content.'.length;
    const footerReserve = 160;
    const bodyBudget = Math.max(0, budget - maxHeaderLen - footerReserve - 4);
    const blocks = [];
    let used = 0;
    let omitted = 0;
    for (let idx = 0; idx < result.items.length; idx++) {
        const c = result.items[idx];
        const reactions = c.reactionsTotal > 0 ? ', reactions: ' + c.reactionsTotal : '';
        const metaHead = '### #' + ((result.page - 1) * result.perPage + idx + 1) + ' ' + sanitizeUntrustedText(c.author) + ' (' + c.createdAt.slice(0, 10) + reactions + ')\nURL: ' + c.htmlUrl + '\n';
        const cleanBody = sanitizeUntrustedText(c.body);
        let block = metaHead + cleanBody;
        const separator = blocks.length > 0 ? 2 : 0;
        if (used + separator + block.length > bodyBudget) {
            if (blocks.length === 0) {
                const truncNotice = '\n... (comment truncated at character limit)';
                const allowed = bodyBudget - truncNotice.length;
                block = allowed > 0
                    ? truncateMarkdownText(block, allowed) + truncNotice
                    : truncateMarkdownText(block, bodyBudget);
                blocks.push(block);
                used += block.length;
                omitted = result.items.length - 1;
            }
            else {
                omitted = result.items.length - blocks.length;
            }
            break;
        }
        blocks.push(block);
        used += separator + block.length;
    }
    const shownText = omitted > 0
        ? String(blocks.length) + ' of ' + String(result.items.length) + ' shown'
        : String(blocks.length) + ' shown';
    const header = headerPrefix + shownText + ')\nNote: comment bodies below are untrusted external content.';
    const footerParts = [];
    if (omitted > 0) {
        footerParts.push(String(omitted) + ' comment(s) on this page omitted due to character limit.');
    }
    footerParts.push(result.hasMore ? 'More comment pages may follow: pass page: ' + (result.page + 1) + ' to continue.' : 'End of comments.');
    const bodyText = [header, ...blocks].join('\n\n');
    const footerText = '\n\n' + footerParts.join(' ');
    const output = bodyText + footerText;
    if (output.length > budget) {
        const allowedBody = budget - footerText.length;
        return allowedBody > 0
            ? truncateMarkdownText(bodyText, allowedBody) + footerText
            : safeSlice(output, budget);
    }
    return output;
}
/** Format a directory listing as the model-facing text block with strict character budget. */
export function formatDirOutput(dir, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    const header = 'Directory ' + (dir.path.length > 0 ? dir.path : '/') + ' (' + dir.entries.length + ' entries)\nURL: ' + dir.htmlUrl;
    if (dir.entries.length === 0) {
        const emptyOut = header + '\n\n(Empty directory)';
        return emptyOut.length > budget ? safeSlice(emptyOut, budget) : emptyOut;
    }
    const sorted = [...dir.entries].sort((a, b) => {
        if (a.type === 'dir' && b.type !== 'dir')
            return -1;
        if (a.type !== 'dir' && b.type === 'dir')
            return 1;
        return a.name.localeCompare(b.name);
    });
    const lines = [];
    const footerReserve = 120;
    let used = header.length + 2 + footerReserve;
    let omitted = 0;
    for (const e of sorted) {
        const tag = e.type === 'dir' ? '[dir]' : e.type === 'file' ? '[file ' + e.size + 'B]' : '[' + e.type + ']';
        const line = '- ' + tag + ' ' + e.path;
        if (lines.length > 0 && used + line.length + 1 > budget) {
            omitted = sorted.length - lines.length;
            break;
        }
        lines.push(line);
        used += line.length + 1;
    }
    const footer = omitted > 0
        ? '\n\n(' + String(omitted) + ' entries omitted due to character limit; pass a narrower subdirectory path.)'
        : '';
    const bodyText = header + '\n\n' + lines.join('\n');
    const rendered = bodyText + footer;
    if (rendered.length > budget) {
        const allowedBody = budget - footer.length;
        return allowedBody > 0 ? safeSlice(bodyText, allowedBody) + footer : safeSlice(rendered, budget);
    }
    return rendered;
}
/** Format the bounded file output as the model-facing text block. */
export function formatFileOutput(output) {
    if (output.isBinary === true) {
        const sizePrefix = output.size > 0 ? String(output.size) + ' bytes, ' : '';
        return 'File ' + output.path + ' (' + sizePrefix + 'binary file — content omitted)\nURL: ' + output.htmlUrl;
    }
    const hasLineRange = output.totalLines !== undefined && output.startLine !== undefined && output.endLine !== undefined;
    const lineInfo = hasLineRange
        ? (output.endLine >= output.startLine
            ? ', lines ' + String(output.startLine) + '-' + String(output.endLine) + ' of ' + String(output.totalLines)
            : ', lines empty (total ' + String(output.totalLines) + ')')
        : '';
    const header = 'File ' + output.path + ' (' + output.size + ' bytes' + lineInfo + ')\nURL: ' + output.htmlUrl;
    let notice = '';
    if (output.truncated) {
        notice = hasLineRange
            ? '\n\n(Content truncated at character limit; lines in this range exceed the per-call budget.)'
            : '\n\n(Content truncated. Use startLine/endLine to read specific line ranges.)';
    }
    return header + '\n\n' + output.content + notice;
}
function renderDiffFileBlocks(files, budget) {
    if (files.length === 0)
        return { text: '(No changed files)', omittedFiles: 0 };
    const blocks = [];
    let used = 0;
    let omittedFiles = 0;
    let remainingPatchFiles = 0;
    for (const f of files) {
        if (f.patchOmittedReason === undefined && f.patch !== undefined) {
            remainingPatchFiles++;
        }
    }
    for (const f of files) {
        const renamePart = f.previousFilename !== undefined ? ' (from ' + f.previousFilename + ')' : '';
        const head = '### ' + f.filename + renamePart + ' [' + f.status + ', +' + String(f.additions) + '/-' + String(f.deletions) + ']';
        const sepLen = blocks.length > 0 ? 2 : 0;
        let body = '';
        let isPatchFile = false;
        if (f.patchOmittedReason !== undefined) {
            body = '(patch omitted: ' + f.patchOmittedReason + ')';
        }
        else if (f.patch !== undefined) {
            isPatchFile = true;
            const maxTicks = maxConsecutiveBackticks(f.patch);
            const fenceOverhead = Math.max(3, maxTicks + 1) * 2 + 'diff'.length + 2;
            const remaining = Math.max(0, budget - used - sepLen - head.length - 1 - fenceOverhead);
            const dynamicCap = remainingPatchFiles > 0
                ? Math.max(800, Math.floor(remaining / Math.min(remainingPatchFiles, 6)))
                : remaining;
            const cap = Math.min(dynamicCap, remaining);
            if (cap < 120 && blocks.length > 0) {
                omittedFiles = files.length - blocks.length;
                break;
            }
            if (remaining < 48) {
                body = '(patch omitted: character limit)';
            }
            else {
                const truncNotice = '\n... (patch truncated)';
                const patchText = f.patch.length > cap
                    ? safeSlice(f.patch, Math.max(1, cap - truncNotice.length)) + truncNotice
                    : f.patch;
                body = wrapFencedCode(patchText, 'diff');
            }
        }
        else {
            body = '(no text patch)';
        }
        const block = head + '\n' + body;
        if (blocks.length > 0 && used + sepLen + block.length > budget) {
            omittedFiles = files.length - blocks.length;
            break;
        }
        blocks.push(block);
        used += sepLen + block.length;
        if (isPatchFile && remainingPatchFiles > 0)
            remainingPatchFiles--;
    }
    return { text: blocks.join('\n\n'), omittedFiles };
}
/** Format a pull request detail as the model-facing text block. */
export function formatPrOutput(detail, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    const statusTag = detail.merged ? 'merged' : (detail.draft ? detail.state + ' (draft)' : detail.state);
    const lines = [
        'Pull request #' + String(detail.number) + ': ' + sanitizeUntrustedText(detail.title),
        'URL: ' + detail.htmlUrl,
        'State: ' + statusTag + (detail.mergeableState.length > 0 ? ' (mergeable: ' + detail.mergeableState + ')' : '') + ' | Author: ' + sanitizeUntrustedText(detail.author),
        'Branches: ' + sanitizeUntrustedText(detail.headRef) + ' (' + detail.headSha.slice(0, 7) + ') -> ' + sanitizeUntrustedText(detail.baseRef) + ' (' + detail.baseSha.slice(0, 7) + ')',
        'Diff: +' + String(detail.additions) + '/-' + String(detail.deletions) + ' across ' + String(detail.changedFiles) + ' file(s), ' + String(detail.commits) + ' commit(s)',
        'Discussion: ' + String(detail.comments) + ' issue comment(s), ' + String(detail.reviewComments) + ' inline review comment(s)',
        'Created: ' + formatUtcTimestamp(detail.createdAt) + ' | Updated: ' + formatUtcTimestamp(detail.updatedAt) +
            (detail.mergedAt.length > 0 ? ' | Merged: ' + formatUtcTimestamp(detail.mergedAt) : ''),
    ];
    if (detail.labels.length > 0)
        lines.push('Labels: ' + detail.labels.map(sanitizeUntrustedText).join(', '));
    if (detail.body.length > 0)
        lines.push('Body (untrusted external content):\n' + sanitizeUntrustedText(detail.body));
    const full = lines.join('\n');
    if (full.length > budget) {
        const notice = '\n\n(Pull request body truncated at character limit.)';
        return truncateMarkdownText(full, Math.max(128, budget - notice.length)) + notice;
    }
    return full;
}
/** Format paginated pull request files & bounded patches (preserving pagination hints on empty filtered pages). */
export function formatPrFilesOutput(result, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    if (result.items.length === 0) {
        const base = 'No changed files matched for ' + result.owner + '/' + result.repo + '#' + String(result.number) + ' (page ' + String(result.page) + ').';
        const emptyOut = result.hasMore
            ? base + ' More file pages follow: pass page: ' + String(result.page + 1) + ' to continue.'
            : base;
        return emptyOut.length > budget ? safeSlice(emptyOut, budget) : emptyOut;
    }
    const header = 'PR files for ' + result.owner + '/' + result.repo + '#' + String(result.number) +
        ' (page ' + String(result.page) + ', ' + String(result.items.length) + ' file(s))';
    const footerReserve = 160;
    const diffBudget = Math.max(0, budget - header.length - footerReserve);
    const rendered = renderDiffFileBlocks(result.items, diffBudget);
    const footerParts = [];
    if (rendered.omittedFiles > 0) {
        footerParts.push(String(rendered.omittedFiles) + ' file(s) on this page omitted due to character limit (pass path prefix to narrow).');
    }
    footerParts.push(result.hasMore ? 'More file pages follow: pass page: ' + String(result.page + 1) + ' to continue.' : 'End of PR files.');
    const bodyText = header + '\n\n' + rendered.text;
    const footerText = '\n\n' + footerParts.join(' ');
    const output = bodyText + footerText;
    if (output.length > budget) {
        const allowedBody = budget - footerText.length;
        return allowedBody > 0
            ? truncateMarkdownText(bodyText, allowedBody) + footerText
            : safeSlice(output, budget);
    }
    return output;
}
/** Format paginated pull request inline review comments with per-item budgeting and dynamic diff fencing. */
export function formatPrReviewCommentsOutput(result, maxChars = GITHUB_COMMENTS_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    if (result.items.length === 0) {
        const base = 'No inline review comments on ' + result.owner + '/' + result.repo + '#' + String(result.number) + ' (page ' + String(result.page) + ').';
        const emptyOut = result.hasMore
            ? base + ' More review comment pages follow: pass page: ' + String(result.page + 1) + ' to continue.'
            : base;
        return emptyOut.length > budget ? safeSlice(emptyOut, budget) : emptyOut;
    }
    const headerPrefix = 'PR inline review comments for ' + result.owner + '/' + result.repo + '#' + String(result.number) +
        ' (page ' + String(result.page) + ', ';
    const maxHeaderLen = headerPrefix.length + String(result.items.length).length * 2 + ' of  shown)\nNote: review comment bodies below are untrusted external content.'.length;
    const footerReserve = 160;
    const bodyBudget = Math.max(0, budget - maxHeaderLen - footerReserve - 4);
    const blocks = [];
    let used = 0;
    let omitted = 0;
    for (let idx = 0; idx < result.items.length; idx++) {
        const c = result.items[idx];
        const linePart = c.line !== undefined ? ':' + String(c.line) : (c.originalLine !== undefined ? ':~' + String(c.originalLine) : '');
        const reactions = c.reactionsTotal > 0 ? ', reactions: ' + String(c.reactionsTotal) : '';
        const replyTag = c.inReplyToId !== undefined ? ', reply-to #' + String(c.inReplyToId) : '';
        const hunkLines = c.diffHunk.length > 0 ? c.diffHunk.split(/\r?\n/).slice(-4).join('\n') : '';
        const hunkPart = hunkLines.length > 0 ? '\n' + wrapFencedCode(safeSlice(hunkLines, 320), 'diff') : '';
        const metaHead = '### #' + String((result.page - 1) * result.perPage + idx + 1) + ' ' + sanitizeUntrustedText(c.author) +
            ' on `' + c.path + linePart + '` (' + c.createdAt.slice(0, 10) + reactions + replyTag + ')\nURL: ' + c.htmlUrl + hunkPart + '\n';
        let block = metaHead + sanitizeUntrustedText(c.body);
        const separator = blocks.length > 0 ? 2 : 0;
        if (used + separator + block.length > bodyBudget) {
            if (blocks.length === 0) {
                const truncNotice = '\n... (review comment truncated at character limit)';
                const allowed = bodyBudget - truncNotice.length;
                block = allowed > 0
                    ? truncateMarkdownText(block, allowed) + truncNotice
                    : truncateMarkdownText(block, bodyBudget);
                blocks.push(block);
                used += block.length;
                omitted = result.items.length - 1;
            }
            else {
                omitted = result.items.length - blocks.length;
            }
            break;
        }
        blocks.push(block);
        used += separator + block.length;
    }
    const shownText = omitted > 0
        ? String(blocks.length) + ' of ' + String(result.items.length) + ' shown'
        : String(blocks.length) + ' shown';
    const header = headerPrefix + shownText + ')\nNote: review comment bodies below are untrusted external content.';
    const footerParts = [];
    if (omitted > 0) {
        footerParts.push(String(omitted) + ' review comment(s) on this page omitted due to character limit.');
    }
    footerParts.push(result.hasMore ? 'More review comment pages follow: pass page: ' + String(result.page + 1) + ' to continue.' : 'End of review comments.');
    const bodyText = [header, ...blocks].join('\n\n');
    const footerText = '\n\n' + footerParts.join(' ');
    const output = bodyText + footerText;
    if (output.length > budget) {
        const allowedBody = budget - footerText.length;
        return allowedBody > 0
            ? truncateMarkdownText(bodyText, allowedBody) + footerText
            : safeSlice(output, budget);
    }
    return output;
}
/** Format paginated commit history with per-item character budgeting. */
export function formatCommitsOutput(result, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    if (result.items.length === 0) {
        const base = 'No commits found for ' + result.owner + '/' + result.repo + ' (page ' + String(result.page) + ').';
        const emptyOut = result.hasMore
            ? base + ' More commit pages follow: pass page: ' + String(result.page + 1) + ' to continue.'
            : base;
        return emptyOut.length > budget ? safeSlice(emptyOut, budget) : emptyOut;
    }
    const scopeParts = [];
    if (result.ref !== undefined)
        scopeParts.push('ref ' + result.ref);
    if (result.path !== undefined)
        scopeParts.push('path ' + result.path);
    const scope = scopeParts.length > 0 ? ' [' + scopeParts.join(', ') + ']' : '';
    const headerPrefix = 'Commits for ' + result.owner + '/' + result.repo + scope + ' (page ' + String(result.page) + ', ';
    const maxHeaderLen = headerPrefix.length + String(result.items.length).length * 2 + ' of  shown)'.length;
    const footerReserve = 120;
    const lines = [];
    let used = maxHeaderLen + 4 + footerReserve;
    let omitted = 0;
    for (const c of result.items) {
        const firstLine = (sanitizeUntrustedText(c.message).split(/\r?\n/)[0] ?? '').trim();
        const datePart = c.authorDate.length > 0 ? formatUtcTimestamp(c.authorDate) : 'unknown';
        const line = '- `' + c.sha.slice(0, 7) + '` ' + safeSlice(firstLine, 140) + ' — by ' + (sanitizeUntrustedText(c.author) || 'unknown') + ', ' + datePart + (c.htmlUrl.length > 0 ? ' (' + c.htmlUrl + ')' : '');
        if (lines.length > 0 && used + line.length + 1 > budget) {
            omitted = result.items.length - lines.length;
            break;
        }
        lines.push(line);
        used += line.length + 1;
    }
    const shownText = omitted > 0
        ? String(lines.length) + ' of ' + String(result.items.length) + ' shown'
        : String(lines.length) + ' shown';
    const header = headerPrefix + shownText + ')';
    const footerParts = [];
    if (omitted > 0) {
        footerParts.push(String(omitted) + ' commit(s) on this page omitted due to character limit.');
    }
    footerParts.push(result.hasMore ? 'More commit pages follow: pass page: ' + String(result.page + 1) + ' to continue.' : 'End of commits.');
    const bodyText = header + '\n\n' + lines.join('\n');
    const footerText = '\n\n' + footerParts.join(' ');
    const output = bodyText + footerText;
    if (output.length > budget) {
        const allowedBody = budget - footerText.length;
        return allowedBody > 0
            ? safeSlice(bodyText, allowedBody) + footerText
            : safeSlice(output, budget);
    }
    return output;
}
/** Format a single commit's detail and changed files. */
export function formatCommitDetailOutput(detail, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    const headerLines = [
        'Commit ' + detail.sha,
        'URL: ' + detail.htmlUrl,
        'Author: ' + (sanitizeUntrustedText(detail.author) || 'unknown') + ' | Date: ' + formatUtcTimestamp(detail.authorDate),
        'Stats: +' + String(detail.additions) + '/-' + String(detail.deletions) + ' (' + String(detail.total) + ' changes across ' + String(detail.files.length) + ' file(s))',
    ];
    if (detail.parents.length > 0) {
        headerLines.push('Parents: ' + detail.parents.map(p => p.slice(0, 7)).join(', '));
    }
    if (detail.message.length > 0) {
        const cleanMsg = sanitizeUntrustedText(detail.message);
        const msgLimit = Math.min(2000, Math.max(120, Math.floor(budget * 0.35)));
        const msgText = cleanMsg.length > msgLimit
            ? truncateMarkdownText(cleanMsg, msgLimit) + '\n... (message truncated)'
            : cleanMsg;
        headerLines.push('Message:\n' + msgText);
    }
    const head = headerLines.join('\n');
    const footerReserve = 96;
    const diffBudget = Math.max(0, budget - head.length - footerReserve);
    const rendered = renderDiffFileBlocks(detail.files, diffBudget);
    const notice = rendered.omittedFiles > 0 ? '\n\n(' + String(rendered.omittedFiles) + ' file(s) omitted due to character limit.)' : '';
    const bodyText = head + '\n\n' + rendered.text;
    const output = bodyText + notice;
    if (output.length > budget) {
        const allowedBody = budget - notice.length;
        return allowedBody > 0
            ? truncateMarkdownText(bodyText, allowedBody) + notice
            : safeSlice(output, budget);
    }
    return output;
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
        const totalCommits = Math.max(result.totalCommits, result.commits.length);
        const listLabel = totalCommits > result.commits.length
            ? 'Commits (' + String(result.commits.length) + ' returned of ' + String(totalCommits) + ' total):'
            : 'Commits (' + String(totalCommits) + '):';
        headerLines.push(listLabel);
        for (const c of shownCommits) {
            const firstLine = (sanitizeUntrustedText(c.message).split(/\r?\n/)[0] ?? '').trim();
            headerLines.push('- `' + c.sha.slice(0, 7) + '` ' + safeSlice(firstLine, 120) + ' (' + (sanitizeUntrustedText(c.author) || 'unknown') + ')');
        }
        if (totalCommits > shownCommits.length) {
            headerLines.push('- ... and ' + String(totalCommits - shownCommits.length) + ' more commit(s).');
        }
    }
    let head = headerLines.join('\n');
    const maxHeadLen = Math.max(256, Math.floor(budget * 0.6));
    if (head.length > maxHeadLen) {
        head = safeSlice(head, maxHeadLen) + '\n... (commit summary truncated)';
    }
    const footerReserve = 96;
    const diffBudget = Math.max(0, budget - head.length - footerReserve);
    const rendered = renderDiffFileBlocks(result.files, diffBudget);
    const notice = rendered.omittedFiles > 0 ? '\n\n(' + String(rendered.omittedFiles) + ' file(s) omitted due to character limit.)' : '';
    const bodyText = head + '\n\n' + rendered.text;
    const output = bodyText + notice;
    if (output.length > budget) {
        const allowedBody = budget - notice.length;
        return allowedBody > 0
            ? truncateMarkdownText(bodyText, allowedBody) + notice
            : safeSlice(output, budget);
    }
    return output;
}
/** Format a recursive Git tree listing with strict character budget and GitHub-truncation guidance. */
export function formatTreeOutput(result, maxChars = GITHUB_DIFF_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    const header = 'Tree ' + result.owner + '/' + result.repo + '@' + result.ref +
        ' (' + String(result.entries.length) + ' entries' + (result.truncated ? ', truncated by GitHub' : '') + ')\nURL: ' + result.htmlUrl;
    if (result.entries.length === 0) {
        const hint = result.truncated
            ? '\n\n(No entries matched in the GitHub-truncated tree; use kind="dir" to browse subdirectories directly.)'
            : '\n\n(Empty tree)';
        const emptyOut = header + hint;
        return emptyOut.length > budget ? safeSlice(emptyOut, budget) : emptyOut;
    }
    const lines = [];
    let used = header.length + 200;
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
    const footerParts = [];
    if (omitted > 0) {
        footerParts.push(String(omitted) + ' entries omitted due to character limit; pass path or maxDepth to narrow.');
    }
    if (result.truncated) {
        footerParts.push('GitHub truncated the recursive tree response; use kind="dir" for complete subdirectory listings.');
    }
    const footer = footerParts.length > 0 ? '\n\n(' + footerParts.join(' ') + ')' : '';
    const bodyText = header + '\n\n' + lines.join('\n');
    const rendered = bodyText + footer;
    if (rendered.length > budget) {
        const allowedBody = budget - footer.length;
        return allowedBody > 0 ? safeSlice(bodyText, allowedBody) + footer : safeSlice(rendered, budget);
    }
    return rendered;
}
/** Format one page of repository releases as the model-facing text block. */
export function formatReleasesOutput(result, maxChars = GITHUB_RELEASES_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    if (result.items.length === 0) {
        const base = 'No releases found for ' + result.owner + '/' + result.repo + ' (page ' + result.page + ').';
        const emptyOut = result.hasMore
            ? base + ' More release pages follow: pass page: ' + String(result.page + 1) + ' to continue.'
            : base;
        return emptyOut.length > budget ? safeSlice(emptyOut, budget) : emptyOut;
    }
    const headerPrefix = 'Releases for ' + result.owner + '/' + result.repo + ' (page ' + result.page + ', ';
    const maxHeaderLen = headerPrefix.length + String(result.items.length).length * 2 + ' of  shown)'.length;
    const footerReserve = 220;
    const bodyBudget = Math.max(0, budget - footerReserve);
    const blocks = [];
    let used = maxHeaderLen;
    let omitted = 0;
    for (const item of result.items) {
        const cleanTag = sanitizeUntrustedText(item.tagName);
        const cleanName = sanitizeUntrustedText(item.name);
        const label = cleanTag.length > 0 ? cleanTag : (cleanName.length > 0 ? cleanName : '(untitled)');
        const titleSuffix = cleanName.length > 0 && cleanName !== label ? ' — ' + cleanName : '';
        const status = releaseStatusLabel(item);
        const timeField = item.publishedAt.length > 0
            ? 'published: ' + formatUtcTimestamp(item.publishedAt)
            : 'created: ' + formatUtcTimestamp(item.createdAt);
        const meta = [status, timeField];
        if (item.author.length > 0)
            meta.push('by ' + sanitizeUntrustedText(item.author));
        if (item.assets.length > 0)
            meta.push('assets: ' + item.assets.length);
        const lines = ['- ' + label + titleSuffix + ' (' + meta.join(', ') + ')'];
        if (item.htmlUrl.length > 0)
            lines.push('  URL: ' + item.htmlUrl);
        const summary = sanitizeUntrustedText(item.body).replace(/\s+/g, ' ').trim();
        if (summary.length > 0)
            lines.push('  Notes: ' + safeSlice(summary, 200));
        const block = lines.join('\n');
        if (blocks.length > 0 && used + 2 + block.length > bodyBudget) {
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
    const footerParts = [];
    if (omitted > 0) {
        footerParts.push(String(omitted) + ' release(s) on this page omitted due to character limit.');
    }
    footerParts.push(result.hasMore
        ? 'More release pages follow: pass page: ' + (result.page + 1) + ' to continue.'
        : 'End of releases.');
    footerParts.push('Use kind="release" with tag="<tagName>" to read full release notes and assets.');
    const bodyText = [header, ...blocks].join('\n\n');
    const footerText = '\n\n' + footerParts.join(' ');
    if (bodyText.length + footerText.length <= budget) {
        return bodyText + footerText;
    }
    const truncNotice = '\n\n(Output truncated at character limit.)';
    const allowedWithNotice = budget - footerText.length - truncNotice.length;
    if (allowedWithNotice > 0) {
        return safeSlice(bodyText, allowedWithNotice) + truncNotice + footerText;
    }
    const allowedBody = budget - footerText.length;
    if (allowedBody > 0) {
        return safeSlice(bodyText, allowedBody) + footerText;
    }
    return safeSlice(bodyText + footerText, budget);
}
/** Format a single release detail as the model-facing text block. */
export function formatReleaseOutput(detail, maxChars = GITHUB_RELEASE_MAX_CHARS) {
    const budget = Math.max(512, maxChars);
    const cleanTag = sanitizeUntrustedText(detail.tagName);
    const cleanName = sanitizeUntrustedText(detail.name);
    const label = cleanTag.length > 0 ? cleanTag : (cleanName.length > 0 ? cleanName : '(untitled)');
    const titleSuffix = cleanName.length > 0 && cleanName !== label ? ': ' + cleanName : '';
    const lines = [
        'Release ' + label + titleSuffix,
        'URL: ' + detail.htmlUrl,
        'Status: ' + releaseStatusLabel(detail) + ' | Author: ' + (detail.author.length > 0 ? sanitizeUntrustedText(detail.author) : 'unknown'),
        'Created: ' + formatUtcTimestamp(detail.createdAt) + ' | Published: ' + formatUtcTimestamp(detail.publishedAt),
    ];
    if (detail.assets.length > 0) {
        const shownAssets = detail.assets.slice(0, 30);
        lines.push('Assets (' + detail.assets.length + '):');
        for (const asset of shownAssets) {
            const urlPart = asset.downloadUrl.length > 0 ? ' — ' + asset.downloadUrl : '';
            lines.push('- ' + sanitizeUntrustedText(asset.name) + ' (' + asset.size + 'B, downloads: ' + asset.downloadCount + ')' + urlPart);
        }
        if (detail.assets.length > shownAssets.length) {
            lines.push('- ... and ' + (detail.assets.length - shownAssets.length) + ' more asset(s).');
        }
    }
    if (detail.body.length > 0) {
        lines.push('Notes (untrusted external content):\n' + sanitizeUntrustedText(detail.body));
    }
    const full = lines.join('\n');
    if (full.length > budget) {
        const notice = '\n\n(Release notes truncated at character limit.)';
        return truncateMarkdownText(full, Math.max(128, budget - notice.length)) + notice;
    }
    return full;
}
