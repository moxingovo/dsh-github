/**
 * The GitHub REST API provider: repository/issue/code search, repository and
 * issue details, issue comments, directory listings, and base64 file content
 * decoding. Anonymous by default; an optional token unlocks code search and
 * raises the rate limit. Every request refuses redirects, and the token is
 * only ever sent to the configured API host.
 */
import { GithubError } from "./types.js";
/** Provider registry id for the REST API implementation. */
export const GITHUB_PROVIDER_ID = 'github-api';
/** Default API base URL. */
export const GITHUB_DEFAULT_BASE_URL = 'https://api.github.com';
/** Default User-Agent header (GitHub requires one). */
export const GITHUB_DEFAULT_USER_AGENT = 'dsh-github';
/** Default per-request timeout (ms). */
export const GITHUB_DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
/** The search endpoints' hard ceiling on page size (the API maximum). */
export const GITHUB_SEARCH_MAX_PER_PAGE = 100;
/**
 * Join baseUrl and an API path without stripping any path prefix in baseUrl
 * (e.g. `https://proxy.example/https://api.github.com` stays intact).
 */
export function buildApiUrl(baseUrl, path, params) {
    const normalizedBase = baseUrl.replace(/\/+$/, '');
    const normalizedPath = path.startsWith('/') ? path : '/' + path;
    const url = new URL(normalizedBase + normalizedPath);
    for (const [key, value] of Object.entries(params))
        url.searchParams.set(key, String(value));
    return url;
}
/** The REST provider. Stateless beyond its options. */
export class GithubApiProvider {
    id = GITHUB_PROVIDER_ID;
    options;
    constructor(options = {}) {
        this.options = options;
    }
    /** Always usable: anonymous access needs no credentials. */
    available() {
        return true;
    }
    /** Search repositories, issues, or code. */
    async search(request, signal) {
        const scope = request.kind === 'repositories' ? 'repositories' : request.kind === 'code' ? 'code' : 'issues';
        const extraHeaders = request.kind === 'code'
            ? { accept: 'application/vnd.github.text-match+json' }
            : undefined;
        const data = await this.requestJson('/search/' + scope, {
            q: request.query,
            page: request.page,
            per_page: request.perPage,
        }, signal, extraHeaders);
        return mapSearchData(data, request.kind, request.page, request.perPage);
    }
    /** Fetch one repository's metadata. */
    async repo(request, signal) {
        const data = await this.requestJson('/repos/' + request.owner + '/' + request.repo, {}, signal);
        return mapRepoData(data);
    }
    /** Fetch one issue or pull request. */
    async issue(request, signal) {
        const data = await this.requestJson('/repos/' + request.owner + '/' + request.repo + '/issues/' + request.number, {}, signal);
        return mapIssueData(data);
    }
    /** Fetch one page of comments under an issue or pull request. */
    async issueComments(request, signal) {
        const data = await this.requestJson('/repos/' + request.owner + '/' + request.repo + '/issues/' + request.number + '/comments', { page: request.page, per_page: request.perPage }, signal);
        return mapIssueCommentsData(data, request.owner, request.repo, request.number, request.page, request.perPage);
    }
    /** Fetch one file's decoded text content (returns a directory listing if the path is a directory). */
    async file(request, signal) {
        const params = {};
        if (request.ref !== undefined && request.ref.length > 0)
            params.ref = request.ref;
        const cleanedPath = request.path.replace(/^\/+|\/+$/g, '');
        // Path segments are encoded so spaces, CJK, and even #/? inside file
        // names survive URL construction (a raw '#' would become a fragment).
        const encodedPath = cleanedPath.length === 0
            ? ''
            : cleanedPath.split('/').map(segment => encodeURIComponent(segment)).join('/');
        const endpoint = '/repos/' + request.owner + '/' + request.repo + '/contents' + (encodedPath.length > 0 ? '/' + encodedPath : '');
        const data = await this.requestJson(endpoint, params, signal);
        return mapContentData(data, request.owner, request.repo, cleanedPath, request.ref);
    }
    /** Fetch one directory listing. */
    async dir(request, signal) {
        const result = await this.file(request, signal);
        if (result.entryType === 'dir') {
            return { path: result.path, htmlUrl: result.htmlUrl, entries: result.entries };
        }
        throw new GithubError('github path "' + result.path + '" is a file, not a directory; use kind=file instead', 'GITHUB_API_ERROR');
    }
    /**
     * One GET against the API host. Refuses any redirect and maps HTTP
     * status classes into structured errors carrying the API's message.
     */
    async requestJson(path, params, signal, extraHeaders) {
        const url = buildApiUrl(this.options.baseUrl ?? GITHUB_DEFAULT_BASE_URL, path, params);
        const token = this.options.token;
        const headers = {
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
            'user-agent': this.options.userAgent ?? GITHUB_DEFAULT_USER_AGENT,
            ...extraHeaders,
        };
        if (token !== undefined && token.length > 0)
            headers.authorization = 'Bearer ' + token;
        const timeoutMs = this.options.requestTimeoutMs ?? GITHUB_DEFAULT_REQUEST_TIMEOUT_MS;
        let response;
        let lastError;
        for (let attempt = 0; attempt < 2; attempt++) {
            const signals = [];
            if (signal !== undefined)
                signals.push(signal);
            signals.push(AbortSignal.timeout(timeoutMs));
            try {
                response = await fetch(url, { signal: AbortSignal.any(signals), redirect: 'manual', headers });
                break;
            }
            catch (cause) {
                if (signal?.aborted === true)
                    throw cause;
                lastError = cause;
                const code = causeCode(cause);
                if (attempt === 0 && code !== undefined && RETRYABLE_NETWORK_CODES.has(code)) {
                    await sleep(300, signal);
                    continue;
                }
                throw requestFailure(cause, url);
            }
        }
        if (response === undefined)
            throw requestFailure(lastError, url);
        if (response.status >= 300 && response.status < 400) {
            throw new GithubError('github refused a redirect (HTTP ' + response.status + ') from ' + url.host, 'GITHUB_REDIRECT_REFUSED', { statusCode: response.status });
        }
        let body;
        try {
            body = await response.json();
        }
        catch (cause) {
            throw new GithubError('github response was not JSON (HTTP ' + response.status + ')', 'GITHUB_BAD_RESPONSE', { cause, statusCode: response.status });
        }
        if (response.status < 200 || response.status >= 300)
            throw httpError(response.status, body, response.headers);
        return body;
    }
}
/**
 * Map a search endpoint payload into one normalized result page.
 */
export function mapSearchData(data, kind, page, perPage) {
    const record = asRecord(data);
    const total = finiteNumber(record.total_count, 0);
    const items = [];
    for (const row of asRecordArray(record.items)) {
        if (kind === 'repositories') {
            const fullName = nonEmptyString(row.full_name);
            const htmlUrl = nonEmptyString(row.html_url);
            if (fullName === undefined || htmlUrl === undefined)
                continue;
            const owner = asRecord(row.owner);
            items.push({
                kind: 'repository',
                htmlUrl,
                title: fullName,
                description: nonEmptyString(row.description) ?? '',
                author: nonEmptyString(owner.login) ?? '',
                state: '',
                stars: finiteNumber(row.stargazers_count, 0),
                comments: 0,
                createdAt: nonEmptyString(row.created_at) ?? '',
            });
            continue;
        }
        if (kind === 'code') {
            const filePath = nonEmptyString(row.path);
            const htmlUrl = nonEmptyString(row.html_url);
            if (filePath === undefined || htmlUrl === undefined)
                continue;
            const repo = asRecord(row.repository);
            const owner = asRecord(repo.owner);
            const repoFullName = nonEmptyString(repo.full_name) ?? '';
            const matches = asRecordArray(row.text_matches)
                .map(m => nonEmptyString(m.fragment))
                .filter((f) => f !== undefined);
            const firstMatch = matches[0];
            const snippet = firstMatch !== undefined
                ? firstMatch.replace(/\s+/g, ' ').trim().slice(0, 180)
                : (nonEmptyString(repo.description) ?? '');
            items.push({
                kind: 'code',
                htmlUrl,
                title: repoFullName.length > 0 ? repoFullName + ':' + filePath : filePath,
                description: snippet,
                author: nonEmptyString(owner.login) ?? '',
                state: '',
                stars: 0,
                comments: 0,
                createdAt: '',
            });
            continue;
        }
        const number = numeric(row.number);
        const htmlUrl = nonEmptyString(row.html_url);
        if (number === undefined || htmlUrl === undefined)
            continue;
        const user = asRecord(row.user);
        items.push({
            kind: 'issue',
            number,
            htmlUrl,
            title: nonEmptyString(row.title) ?? '',
            description: nonEmptyString(row.body) ?? '',
            author: nonEmptyString(user.login) ?? '',
            state: issueState(row.state),
            stars: 0,
            comments: finiteNumber(row.comments, 0),
            createdAt: nonEmptyString(row.created_at) ?? '',
        });
    }
    return { kind, totalCount: total, page, perPage, hasMore: page * perPage < total, items };
}
/** Map a repository endpoint payload into the normalized detail. */
export function mapRepoData(data) {
    const record = asRecord(data);
    const license = asRecord(record.license);
    return {
        fullName: nonEmptyString(record.full_name) ?? '',
        htmlUrl: nonEmptyString(record.html_url) ?? '',
        description: nonEmptyString(record.description) ?? '',
        stars: finiteNumber(record.stargazers_count, 0),
        forks: finiteNumber(record.forks_count, 0),
        openIssues: finiteNumber(record.open_issues_count, 0),
        language: nonEmptyString(record.language) ?? '',
        license: nonEmptyString(license.spdx_id) ?? nonEmptyString(license.name) ?? '',
        topics: stringArray(record.topics),
        homepage: nonEmptyString(record.homepage) ?? '',
        defaultBranch: nonEmptyString(record.default_branch) ?? '',
        archived: record.archived === true,
        createdAt: nonEmptyString(record.created_at) ?? '',
        pushedAt: nonEmptyString(record.pushed_at) ?? '',
    };
}
/** Map an issue endpoint payload into the normalized detail. */
export function mapIssueData(data) {
    const record = asRecord(data);
    const user = asRecord(record.user);
    return {
        number: finiteNumber(record.number, 0),
        title: nonEmptyString(record.title) ?? '',
        body: nonEmptyString(record.body) ?? '',
        state: nonEmptyString(record.state) ?? '',
        author: nonEmptyString(user.login) ?? '',
        labels: stringArray(asRecordArray(record.labels).map(label => label.name)),
        comments: finiteNumber(record.comments, 0),
        htmlUrl: nonEmptyString(record.html_url) ?? '',
        createdAt: nonEmptyString(record.created_at) ?? '',
        updatedAt: nonEmptyString(record.updated_at) ?? '',
        pullRequest: record.pull_request !== undefined,
    };
}
/** Map an issue comments endpoint payload into one normalized page. */
export function mapIssueCommentsData(data, owner, repo, number, page, perPage) {
    const items = [];
    for (const row of asRecordArray(data)) {
        const id = finiteNumber(row.id, 0);
        const user = asRecord(row.user);
        const reactions = asRecord(row.reactions);
        items.push({
            id,
            author: nonEmptyString(user.login) ?? '',
            body: nonEmptyString(row.body) ?? '',
            htmlUrl: nonEmptyString(row.html_url) ?? '',
            createdAt: nonEmptyString(row.created_at) ?? '',
            updatedAt: nonEmptyString(row.updated_at) ?? '',
            reactionsTotal: finiteNumber(reactions.total_count, 0),
        });
    }
    return { owner, repo, number, page, perPage, hasMore: items.length >= perPage, items };
}
/**
 * Map a contents endpoint payload into either a directory listing (when the API
 * returns an array) or decoded file text.
 * @throws GithubError GITHUB_FILE_TOO_LARGE when the API omits file content.
 */
export function mapContentData(data, owner, repo, requestedPath, ref) {
    const encodeSegments = (text) => text.split('/').map(segment => encodeURIComponent(segment)).join('/');
    const refSegment = ref !== undefined && ref.length > 0 ? encodeURIComponent(ref) : 'HEAD';
    if (Array.isArray(data)) {
        const entries = [];
        for (const row of asRecordArray(data)) {
            const name = nonEmptyString(row.name);
            const entryPath = nonEmptyString(row.path);
            if (name === undefined || entryPath === undefined)
                continue;
            const rawType = nonEmptyString(row.type);
            const type = rawType === 'dir' || rawType === 'symlink' || rawType === 'submodule' ? rawType : 'file';
            const fallbackUrl = 'https://github.com/' + owner + '/' + repo + '/' + (type === 'dir' ? 'tree' : 'blob') + '/' + refSegment + '/' + encodeSegments(entryPath);
            entries.push({
                name,
                path: entryPath,
                type,
                size: finiteNumber(row.size, 0),
                htmlUrl: nonEmptyString(row.html_url) ?? fallbackUrl,
            });
        }
        const dirUrl = requestedPath.length > 0
            ? 'https://github.com/' + owner + '/' + repo + '/tree/' + refSegment + '/' + encodeSegments(requestedPath)
            : 'https://github.com/' + owner + '/' + repo + '/tree/' + refSegment;
        return { entryType: 'dir', path: requestedPath, htmlUrl: dirUrl, entries };
    }
    return { entryType: 'file', ...mapFileData(data, owner, repo, ref) };
}
/**
 * Map a contents endpoint file payload into decoded text.
 * @throws GithubError GITHUB_FILE_TOO_LARGE when the API omits the content.
 */
export function mapFileData(data, owner, repo, ref) {
    const record = asRecord(data);
    const path = nonEmptyString(record.path) ?? '';
    const rawContent = record.content;
    const size = finiteNumber(record.size, 0);
    const encodeSegments = (text) => text.split('/').map(segment => encodeURIComponent(segment)).join('/');
    const refSegment = ref !== undefined && ref.length > 0 ? encodeURIComponent(ref) : 'HEAD';
    const fallbackHtmlUrl = 'https://github.com/' + owner + '/' + repo + '/blob/' + refSegment + '/' + encodeSegments(path);
    const htmlUrl = nonEmptyString(record.html_url) ?? fallbackHtmlUrl;
    if (typeof rawContent !== 'string' || (rawContent.length === 0 && size > 0)) {
        throw new GithubError('github did not inline this file (files over 1MB are not decoded)', 'GITHUB_FILE_TOO_LARGE');
    }
    if (rawContent.length === 0) {
        return { path, htmlUrl, size, content: '' };
    }
    const bytes = Buffer.from(rawContent, 'base64');
    const probeLen = Math.min(bytes.length, 8192);
    let isBinary = false;
    for (let i = 0; i < probeLen; i++) {
        if (bytes[i] === 0) {
            isBinary = true;
            break;
        }
    }
    if (isBinary) {
        return { path, htmlUrl, size, content: '', isBinary: true };
    }
    return {
        path,
        htmlUrl,
        size,
        content: bytes.toString('utf8'),
    };
}
const RETRYABLE_NETWORK_CODES = new Set([
    'ECONNRESET',
    'ETIMEDOUT',
    'EPIPE',
    'UND_ERR_SOCKET',
    'UND_ERR_CONNECT_TIMEOUT',
]);
function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted === true) {
            reject(signal.reason);
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal?.reason);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}
const TLS_INTERCEPTION_CODES = new Set([
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'UNABLE_TO_GET_ISSUER_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'CERT_HAS_EXPIRED',
    'CERT_NOT_YET_VALID',
    'ERR_TLS_CERT_ALTNAME_INVALID',
]);
function causeCode(cause) {
    const wrapped = asRecord(cause);
    const inner = asRecord(wrapped.cause);
    const code = inner.code ?? wrapped.code;
    return typeof code === 'string' && code.length > 0 ? code : undefined;
}
function requestFailure(cause, url) {
    const code = causeCode(cause);
    if (code !== undefined && TLS_INTERCEPTION_CODES.has(code)) {
        return new GithubError('github request failed: the HTTPS connection to ' + url.host + ' was intercepted (' + code + '). ' +
            'A proxy, antivirus scanner, or a local GitHub accelerator is re-signing the connection with its own root certificate, ' +
            'and this runtime trusts only its built-in CA list, not the OS certificate store. ' +
            'Either make the runtime trust that root CA (start it with NODE_EXTRA_CA_CERTS pointing at the exported PEM, ' +
            'or NODE_OPTIONS=--use-system-ca), or point baseUrl at an endpoint you control.', 'GITHUB_TLS_UNTRUSTED', { cause });
    }
    const detail = code === undefined ? String(cause) : String(cause) + ' [' + code + ']';
    return new GithubError('github request failed: ' + detail, 'GITHUB_REQUEST_FAILED', { cause });
}
/** Map a non-2xx status plus error body into the structured error. */
function httpError(status, body, headers) {
    const message = nonEmptyString(asRecord(body).message) ?? '';
    const detail = message.length > 0 ? ': ' + message : '';
    let rateInfo = '';
    if (status === 403 && headers !== undefined) {
        const remaining = headers.get('x-ratelimit-remaining');
        const reset = headers.get('x-ratelimit-reset');
        if (remaining !== null) {
            const resetText = reset !== null && /^\d+$/.test(reset)
                ? ', resets at ' + new Date(Number(reset) * 1000).toISOString()
                : '';
            rateInfo = ' [rate-limit remaining=' + remaining + resetText + ']';
        }
    }
    switch (status) {
        case 401: return new GithubError('github requires authentication for this data' + detail, 'GITHUB_UNAUTHORIZED', { statusCode: status });
        case 403: return new GithubError('github denied the request (rate limit or permissions)' + detail + rateInfo, 'GITHUB_FORBIDDEN', { statusCode: status });
        case 404: return new GithubError('github could not find the requested resource' + detail, 'GITHUB_NOT_FOUND', { statusCode: status });
        case 422: return new GithubError('github rejected the search query' + detail, 'GITHUB_API_ERROR', { statusCode: status });
        default: return new GithubError('github API error ' + status + detail, 'GITHUB_API_ERROR', { statusCode: status });
    }
}
function issueState(value) {
    return value === 'open' || value === 'closed' ? value : '';
}
function asRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
}
function asRecordArray(value) {
    if (!Array.isArray(value))
        return [];
    return value.filter((item) => typeof item === 'object' && item !== null && !Array.isArray(item));
}
function stringArray(value) {
    if (!Array.isArray(value))
        return [];
    const result = [];
    for (const entry of value) {
        const text = nonEmptyString(entry);
        if (text !== undefined)
            result.push(text);
    }
    return result;
}
function finiteNumber(value, fallback) {
    const parsed = numeric(value);
    return parsed === undefined ? fallback : parsed;
}
function numeric(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return undefined;
    return value;
}
function nonEmptyString(value) {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}
//# sourceMappingURL=provider.js.map