/**
 * The GitHub REST API provider: repository/issue/code search, repository,
 * issue, pull request, review comments, commits, compare, recursive tree,
 * release details, directory listings, base64/raw file content decoding, and
 * bounded in-memory ETag/304 conditional caching. Anonymous by default; an
 * optional token (literal, tokenFile, tokenEnv, or tokenResolver) unlocks code
 * search and raises the rate limit. Every request refuses redirects, and the
 * token is only ever sent to the configured API host.
 */
import { EtagLruCache, GITHUB_DEFAULT_BASE_URL, GITHUB_DEFAULT_USER_AGENT, GITHUB_ERROR_BODY_MAX_BYTES, GITHUB_ETAG_CACHE_MAX_BYTES, GITHUB_ETAG_CACHE_MAX_ENTRIES, GITHUB_JSON_RESPONSE_MAX_BYTES, GITHUB_RAW_FILE_MAX_BYTES, RETRYABLE_NETWORK_CODES, assertValidTokenValue, authFingerprint, causeCode, clampTimeoutMs, createOperationSignal, decodeTextBytes, formatRedirectRefusedMessage, httpError, isContentsTooLargeError, parseErrorBodySnippet, readErrorBodySnippet, readRawFileResponse, readResponseTextWithLimit, readTokenFileSafely, requestFailure, sleep, } from "./http.js";
import { GITHUB_SEARCH_MAX_PER_PAGE, mapCommitDetailData, mapCommitsData, mapCompareData, mapContentData, mapIssueCommentsData, mapIssueData, mapPrData, mapPrFilesData, mapPrReviewCommentsData, mapReleaseData, mapReleasesData, mapRepoData, mapSearchData, mapTreeData, } from "./mappers.js";
import { GithubError } from "./types.js";
import { assertPositiveInt, assertSafeRepoSegment, buildApiUrl, encodePathSegments, inferWebOriginFromBaseUrl, isCredentialSafeUrl, normalizeGitRef, normalizeReleaseTag, normalizeRepoPath, } from "./url.js";
export { GITHUB_ERROR_CODES, GithubError } from "./types.js";
export { GITHUB_DEFAULT_BASE_URL, GITHUB_DEFAULT_REQUEST_TIMEOUT_MS, GITHUB_DEFAULT_USER_AGENT, GITHUB_ERROR_BODY_MAX_BYTES, GITHUB_ETAG_CACHE_MAX_BYTES, GITHUB_ETAG_CACHE_MAX_ENTRIES, GITHUB_JSON_RESPONSE_MAX_BYTES, GITHUB_MAX_TIMEOUT_MS, GITHUB_RAW_FILE_MAX_BYTES, GITHUB_TOKEN_FILE_MAX_BYTES, causeCode, clampTimeoutMs, decodeTextBytes, expandTildePath, safeSlice, } from "./http.js";
export { GITHUB_SEARCH_MAX_PER_PAGE, GITHUB_SEARCH_RESULT_CAP, mapCommitDetailData, mapCommitsData, mapCompareData, mapContentData, mapDiffFiles, mapFileData, mapIssueCommentsData, mapIssueData, mapPrData, mapPrFilesData, mapPrReviewCommentsData, mapReleaseData, mapReleasesData, mapRepoData, mapSearchData, mapTreeData, } from "./mappers.js";
export { GITHUB_DEFAULT_ALLOWED_URL_HOSTS, assertSafeRepoSegment, assertValidAllowedUrlHost, assertValidBaseUrl, buildApiUrl, encodePathSegments, inferWebOriginFromBaseUrl, isCredentialSafeUrl, isLoopbackHostname, normalizeGitRef, normalizeHostname, normalizeReleaseTag, normalizeRepoPath, parseGithubUrl, patchSkipReason, } from "./url.js";
/** Provider registry id for the REST API implementation. */
export const GITHUB_PROVIDER_ID = 'github-api';
function isAborted(signal) {
    return signal?.aborted === true;
}
/** The REST provider with bounded in-memory ETag/304 conditional caching and dynamic token resolution. */
export class GithubApiProvider {
    id = GITHUB_PROVIDER_ID;
    options;
    etagCache;
    constructor(options = {}) {
        this.options = options;
        this.etagCache = new EtagLruCache(options.etagCacheMaxEntries ?? GITHUB_ETAG_CACHE_MAX_ENTRIES, options.etagCacheMaxBytes ?? GITHUB_ETAG_CACHE_MAX_BYTES);
    }
    /** Always usable: anonymous access needs no credentials. */
    available() {
        return true;
    }
    /** Clear all in-memory ETag cache entries (invoked on plugin dispose). */
    clearCache() {
        this.etagCache.clear();
    }
    apiBaseUrl() {
        return this.options.baseUrl ?? GITHUB_DEFAULT_BASE_URL;
    }
    webOrigin() {
        return inferWebOriginFromBaseUrl(this.apiBaseUrl());
    }
    operationTimeoutMs() {
        return clampTimeoutMs(this.options.requestTimeoutMs);
    }
    /** Search repositories, issues, or code. */
    async search(request, signal) {
        const query = request.query.trim();
        if (query.length === 0) {
            throw new GithubError('github query must be a non-empty string', 'GITHUB_BAD_REQUEST');
        }
        const page = assertPositiveInt(request.page, 'page');
        const perPage = assertPositiveInt(request.perPage, 'perPage', GITHUB_SEARCH_MAX_PER_PAGE);
        const scope = request.kind === 'repositories' ? 'repositories' : request.kind === 'code' ? 'code' : 'issues';
        const extraHeaders = request.kind === 'code'
            ? { accept: 'application/vnd.github.text-match+json' }
            : undefined;
        const params = {
            q: query,
            page,
            per_page: perPage,
        };
        if (request.sort !== undefined && request.sort.trim().length > 0)
            params.sort = request.sort.trim();
        if (request.order !== undefined)
            params.order = request.order;
        const data = await this.requestJson('/search/' + scope, params, signal, extraHeaders, false);
        return mapSearchData(data, request.kind, page, perPage);
    }
    /** Fetch one repository's metadata. */
    async repo(request, signal) {
        const owner = assertSafeRepoSegment(request.owner, 'owner');
        const repo = assertSafeRepoSegment(request.repo, 'repo');
        const data = await this.requestJson('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo), {}, signal);
        return mapRepoData(data);
    }
    /** Fetch one issue or pull request. */
    async issue(request, signal) {
        const owner = assertSafeRepoSegment(request.owner, 'owner');
        const repo = assertSafeRepoSegment(request.repo, 'repo');
        const issueNumber = assertPositiveInt(request.number, 'number');
        const data = await this.requestJson('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/issues/' + String(issueNumber), {}, signal);
        return mapIssueData(data);
    }
    /** Fetch one page of comments under an issue or pull request. */
    async issueComments(request, signal) {
        const owner = assertSafeRepoSegment(request.owner, 'owner');
        const repo = assertSafeRepoSegment(request.repo, 'repo');
        const issueNumber = assertPositiveInt(request.number, 'number');
        const page = assertPositiveInt(request.page, 'page');
        const perPage = assertPositiveInt(request.perPage, 'perPage', GITHUB_SEARCH_MAX_PER_PAGE);
        const { body, headers } = await this.requestJsonWithHeaders('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/issues/' + String(issueNumber) + '/comments', { page, per_page: perPage }, signal);
        return mapIssueCommentsData(body, owner, repo, issueNumber, page, perPage, headers);
    }
    /** Fetch one pull request's full metadata (branches, SHAs, diff stats, merge status). */
    async pr(request, signal) {
        const owner = assertSafeRepoSegment(request.owner, 'owner');
        const repo = assertSafeRepoSegment(request.repo, 'repo');
        const prNumber = assertPositiveInt(request.number, 'number');
        const data = await this.requestJson('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/pulls/' + String(prNumber), {}, signal);
        return mapPrData(data);
    }
    /** Fetch one page of changed files & bounded patches for a pull request (optionally filtered by path prefix). */
    async prFiles(request, signal) {
        const owner = assertSafeRepoSegment(request.owner, 'owner');
        const repo = assertSafeRepoSegment(request.repo, 'repo');
        const prNumber = assertPositiveInt(request.number, 'number');
        const page = assertPositiveInt(request.page, 'page');
        const perPage = assertPositiveInt(request.perPage, 'perPage', GITHUB_SEARCH_MAX_PER_PAGE);
        const pathPrefix = request.path === undefined || request.path.trim().length === 0 ? undefined : normalizeRepoPath(request.path);
        const { body, headers } = await this.requestJsonWithHeaders('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/pulls/' + String(prNumber) + '/files', { page, per_page: perPage }, signal);
        return mapPrFilesData(body, owner, repo, prNumber, page, perPage, headers, pathPrefix);
    }
    /** Fetch one page of inline code-review comments for a pull request. */
    async prReviewComments(request, signal) {
        const owner = assertSafeRepoSegment(request.owner, 'owner');
        const repo = assertSafeRepoSegment(request.repo, 'repo');
        const prNumber = assertPositiveInt(request.number, 'number');
        const page = assertPositiveInt(request.page, 'page');
        const perPage = assertPositiveInt(request.perPage, 'perPage', GITHUB_SEARCH_MAX_PER_PAGE);
        const { body, headers } = await this.requestJsonWithHeaders('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/pulls/' + String(prNumber) + '/comments', { page, per_page: perPage }, signal);
        return mapPrReviewCommentsData(body, owner, repo, prNumber, page, perPage, headers);
    }
    /** Fetch one page of repository commits (optionally filtered by ref/sha, path, author, since, until). */
    async commits(request, signal) {
        const owner = assertSafeRepoSegment(request.owner, 'owner');
        const repo = assertSafeRepoSegment(request.repo, 'repo');
        const page = assertPositiveInt(request.page, 'page');
        const perPage = assertPositiveInt(request.perPage, 'perPage', GITHUB_SEARCH_MAX_PER_PAGE);
        const params = { page, per_page: perPage };
        const ref = request.ref !== undefined && request.ref.trim().length > 0 ? normalizeGitRef(request.ref, 'ref') : undefined;
        const rawPath = request.path !== undefined && request.path.trim().length > 0 ? normalizeRepoPath(request.path) : undefined;
        const path = rawPath !== undefined && rawPath.length > 0 ? rawPath : undefined;
        if (ref !== undefined)
            params.sha = ref;
        if (path !== undefined)
            params.path = path;
        if (request.author !== undefined && request.author.trim().length > 0)
            params.author = request.author.trim();
        if (request.since !== undefined && request.since.trim().length > 0)
            params.since = request.since.trim();
        if (request.until !== undefined && request.until.trim().length > 0)
            params.until = request.until.trim();
        const { body, headers } = await this.requestJsonWithHeaders('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/commits', params, signal);
        return mapCommitsData(body, owner, repo, page, perPage, headers, ref, path);
    }
    /** Fetch one commit's full metadata, diff stats, and bounded file patches. */
    async commit(request, signal) {
        const owner = assertSafeRepoSegment(request.owner, 'owner');
        const repo = assertSafeRepoSegment(request.repo, 'repo');
        const ref = normalizeGitRef(request.ref, 'ref');
        const data = await this.requestJson('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/commits/' + encodePathSegments(ref), {}, signal);
        return mapCommitDetailData(data);
    }
    /** Compare two Git refs (`base...head`) returning commits and changed files. */
    async compare(request, signal) {
        const owner = assertSafeRepoSegment(request.owner, 'owner');
        const repo = assertSafeRepoSegment(request.repo, 'repo');
        const base = normalizeGitRef(request.base, 'base');
        const head = normalizeGitRef(request.head, 'head');
        const data = await this.requestJson('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/compare/' + encodePathSegments(base) + '...' + encodePathSegments(head), {}, signal);
        return mapCompareData(data, owner, repo, base, head, this.webOrigin());
    }
    /** Fetch a recursive repository tree (`/git/trees/{ref}?recursive=1`) with optional path prefix and maxDepth filter. */
    async tree(request, signal) {
        const owner = assertSafeRepoSegment(request.owner, 'owner');
        const repo = assertSafeRepoSegment(request.repo, 'repo');
        const ref = request.ref !== undefined && request.ref.trim().length > 0 ? normalizeGitRef(request.ref, 'ref') : 'HEAD';
        const pathPrefix = request.path !== undefined && request.path.trim().length > 0 ? normalizeRepoPath(request.path) : undefined;
        if (request.maxDepth !== undefined) {
            assertPositiveInt(request.maxDepth, 'maxDepth', 20);
        }
        const data = await this.requestJson('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/git/trees/' + encodePathSegments(ref), { recursive: 1 }, signal);
        return mapTreeData(data, owner, repo, ref, pathPrefix, request.maxDepth, this.webOrigin());
    }
    /**
     * Fetch one file's decoded text content (returns a directory listing if the path is a directory).
     * For files between 1 MB and 5 MB where `/contents` omits base64 inline data or returns HTTP 403 `too_large`,
     * falls back once to streaming `application/vnd.github.raw+json` with a shared operation timeout budget
     * and early binary abort.
     */
    async file(request, signal) {
        const owner = assertSafeRepoSegment(request.owner, 'owner');
        const repo = assertSafeRepoSegment(request.repo, 'repo');
        const cleanedPath = normalizeRepoPath(request.path);
        const ref = request.ref !== undefined && request.ref.trim().length > 0
            ? normalizeGitRef(request.ref, 'ref')
            : undefined;
        const params = {};
        if (ref !== undefined)
            params.ref = ref;
        const encodedPath = cleanedPath.length === 0 ? '' : encodePathSegments(cleanedPath);
        const endpoint = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/contents' + (encodedPath.length > 0 ? '/' + encodedPath : '');
        const refSegment = ref !== undefined ? encodePathSegments(ref) : 'HEAD';
        const webOrigin = this.webOrigin();
        const fallbackHtmlUrl = webOrigin + '/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/blob/' + refSegment + '/' + encodePathSegments(cleanedPath);
        // One shared deadline spans both the initial `/contents` call and any 403/large raw fallback.
        const operationSignal = createOperationSignal(this.operationTimeoutMs(), signal);
        let data;
        try {
            data = await this.requestJson(endpoint, params, signal, undefined, true, operationSignal);
        }
        catch (error) {
            if (cleanedPath.length > 0 && isContentsTooLargeError(error)) {
                const raw = await this.requestRawFile(endpoint, params, GITHUB_RAW_FILE_MAX_BYTES, signal, operationSignal);
                if (raw.isBinary) {
                    return { entryType: 'file', path: cleanedPath, htmlUrl: fallbackHtmlUrl, size: raw.reportedSize ?? 0, content: '', isBinary: true };
                }
                const decoded = decodeTextBytes(raw.bytes);
                if (decoded.isBinary) {
                    return { entryType: 'file', path: cleanedPath, htmlUrl: fallbackHtmlUrl, size: raw.bytes.byteLength, content: '', isBinary: true };
                }
                return { entryType: 'file', path: cleanedPath, htmlUrl: fallbackHtmlUrl, size: raw.bytes.byteLength, content: decoded.content };
            }
            throw error;
        }
        if (!Array.isArray(data)) {
            const record = typeof data === 'object' && data !== null ? data : {};
            const entryKind = typeof record.type === 'string' && record.type.length > 0 ? record.type : undefined;
            const size = typeof record.size === 'number' && Number.isFinite(record.size) ? record.size : 0;
            const encoding = typeof record.encoding === 'string' && record.encoding.length > 0 ? record.encoding : undefined;
            const rawContent = record.content;
            const needsRawFallback = (entryKind === undefined || entryKind === 'file') && size > 0 && size <= GITHUB_RAW_FILE_MAX_BYTES && ((encoding !== undefined && encoding !== 'base64') ||
                typeof rawContent !== 'string' ||
                rawContent.trim().length === 0);
            if (needsRawFallback) {
                const raw = await this.requestRawFile(endpoint, params, GITHUB_RAW_FILE_MAX_BYTES, signal, operationSignal);
                const path = typeof record.path === 'string' && record.path.length > 0 ? record.path : cleanedPath;
                const resolvedFallbackUrl = webOrigin + '/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/blob/' + refSegment + '/' + encodePathSegments(path);
                const htmlUrl = typeof record.html_url === 'string' && record.html_url.length > 0 ? record.html_url : resolvedFallbackUrl;
                if (raw.isBinary) {
                    return { entryType: 'file', path, htmlUrl, size: size > 0 ? size : (raw.reportedSize ?? 0), content: '', isBinary: true };
                }
                const decoded = decodeTextBytes(raw.bytes);
                if (decoded.isBinary) {
                    return { entryType: 'file', path, htmlUrl, size: raw.bytes.byteLength || size, content: '', isBinary: true };
                }
                return { entryType: 'file', path, htmlUrl, size: raw.bytes.byteLength || size, content: decoded.content };
            }
        }
        return mapContentData(data, owner, repo, cleanedPath, ref, webOrigin);
    }
    /** Fetch one directory listing. */
    async dir(request, signal) {
        const result = await this.file(request, signal);
        if (result.entryType === 'dir') {
            return { path: result.path, htmlUrl: result.htmlUrl, entries: result.entries };
        }
        throw new GithubError('github path "' + result.path + '" is a file, not a directory; use kind=file instead', 'GITHUB_BAD_REQUEST');
    }
    /** Fetch one page of repository releases (newest first, including pre-releases). */
    async releases(request, signal) {
        const owner = assertSafeRepoSegment(request.owner, 'owner');
        const repo = assertSafeRepoSegment(request.repo, 'repo');
        const page = assertPositiveInt(request.page, 'page');
        const perPage = assertPositiveInt(request.perPage, 'perPage', GITHUB_SEARCH_MAX_PER_PAGE);
        const { body, headers } = await this.requestJsonWithHeaders('/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/releases', { page, per_page: perPage }, signal);
        return mapReleasesData(body, owner, repo, page, perPage, headers);
    }
    /** Fetch one release by tag name, or the latest non-prerelease release when tag is omitted. */
    async release(request, signal) {
        const owner = assertSafeRepoSegment(request.owner, 'owner');
        const repo = assertSafeRepoSegment(request.repo, 'repo');
        const rawTag = request.tag?.trim();
        const hasTag = rawTag !== undefined && rawTag.length > 0;
        let endpoint;
        if (hasTag) {
            const tag = normalizeReleaseTag(rawTag);
            endpoint = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/releases/tags/' + encodePathSegments(tag);
        }
        else {
            endpoint = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/releases/latest';
        }
        let data;
        try {
            data = await this.requestJson(endpoint, {}, signal);
        }
        catch (error) {
            if (!hasTag && error instanceof GithubError && error.code === 'GITHUB_NOT_FOUND') {
                throw new GithubError(error.message + '; use kind="releases" if the repo only has pre-releases', 'GITHUB_NOT_FOUND', { cause: error, ...(error.statusCode === undefined ? {} : { statusCode: error.statusCode }) });
            }
            throw error;
        }
        return mapReleaseData(data);
    }
    /**
     * Resolve the optional Bearer token dynamically: literal `token` >
     * `tokenFile` (expands `~/`, capped at 4 KiB, regular files only, re-read
     * asynchronously on every request) > `process.env[tokenEnv]` > optional `tokenResolver`.
     */
    async resolveToken(signal) {
        if (isAborted(signal))
            throw signal.reason;
        if (this.options.token !== undefined) {
            const literal = assertValidTokenValue(this.options.token, 'token');
            if (literal.length > 0)
                return literal;
        }
        const file = this.options.tokenFile?.trim();
        if (file !== undefined && file.length > 0) {
            const fromFile = await readTokenFileSafely(file, signal);
            if (fromFile !== undefined && fromFile.length > 0)
                return fromFile;
        }
        const envName = this.options.tokenEnv?.trim();
        if (envName !== undefined && envName.length > 0) {
            const rawEnv = process.env[envName];
            if (rawEnv !== undefined) {
                const value = assertValidTokenValue(rawEnv, 'environment variable ' + envName);
                if (value.length > 0)
                    return value;
            }
        }
        if (this.options.tokenResolver !== undefined) {
            if (isAborted(signal))
                throw signal.reason;
            let resolvedRaw;
            try {
                const pending = Promise.resolve(this.options.tokenResolver(signal));
                resolvedRaw = signal === undefined
                    ? await pending
                    : await new Promise((resolve, reject) => {
                        if (signal.aborted) {
                            reject(signal.reason);
                            return;
                        }
                        const onAbort = () => { reject(signal.reason); };
                        signal.addEventListener('abort', onAbort, { once: true });
                        pending.then((val) => { signal.removeEventListener('abort', onAbort); resolve(val); }, (err) => { signal.removeEventListener('abort', onAbort); reject(err); });
                    });
            }
            catch (error) {
                if (isAborted(signal))
                    throw error;
                // Resolver lookup errors fall through to anonymous access.
            }
            if (resolvedRaw !== undefined) {
                const rawValue = typeof resolvedRaw === 'string' ? resolvedRaw : resolvedRaw.token;
                const sourceLabel = typeof resolvedRaw === 'string'
                    ? 'tokenResolver'
                    : (resolvedRaw.source !== undefined && resolvedRaw.source.trim().length > 0 ? resolvedRaw.source.trim() : 'tokenResolver');
                const resolved = assertValidTokenValue(rawValue, sourceLabel);
                if (resolved.length > 0)
                    return resolved;
            }
        }
        return undefined;
    }
    /** Fail closed when credentials are configured for a non-loopback plain HTTP baseUrl. */
    assertCredentialTransport(url, rawToken) {
        if (rawToken === undefined || rawToken.length === 0)
            return undefined;
        if (!isCredentialSafeUrl(url)) {
            throw new GithubError('github refused to send credentials over non-loopback plain HTTP (' + url.origin + '); use HTTPS for baseUrl or remove token/tokenFile/tokenEnv for anonymous requests', 'GITHUB_BAD_REQUEST');
        }
        return rawToken;
    }
    async requestJson(path, params, callerSignal, extraHeaders, useEtagCache = true, sharedSignal) {
        const { body } = await this.requestJsonWithHeaders(path, params, callerSignal, extraHeaders, useEtagCache, sharedSignal);
        return body;
    }
    async requestJsonWithHeaders(path, params, callerSignal, extraHeaders, useEtagCache = true, sharedSignal) {
        const url = buildApiUrl(this.apiBaseUrl(), path, params);
        const opSignal = sharedSignal ?? createOperationSignal(this.operationTimeoutMs(), callerSignal);
        let rawToken;
        try {
            rawToken = await this.resolveToken(opSignal);
        }
        catch (err) {
            if (isAborted(callerSignal))
                throw err;
            if (isAborted(opSignal))
                throw requestFailure(err, url);
            throw err;
        }
        const effectiveToken = this.assertCredentialTransport(url, rawToken);
        const ua = this.options.userAgent?.trim();
        const headers = {
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
            'user-agent': ua !== undefined && ua.length > 0 ? ua : GITHUB_DEFAULT_USER_AGENT,
            ...extraHeaders,
        };
        if (effectiveToken !== undefined && effectiveToken.length > 0)
            headers.authorization = 'Bearer ' + effectiveToken;
        const cacheable = useEtagCache && this.etagCache.enabled;
        const cacheKey = cacheable ? authFingerprint(effectiveToken) + '|' + (headers.accept ?? '') + '|' + url.toString() : '';
        const cached = cacheable ? this.etagCache.get(cacheKey) : undefined;
        if (cached !== undefined) {
            headers['if-none-match'] = cached.etag;
        }
        let response;
        let lastError;
        for (let attempt = 0; attempt < 2; attempt++) {
            if (isAborted(callerSignal))
                throw callerSignal.reason;
            try {
                response = await fetch(url, { signal: opSignal, redirect: 'manual', headers });
                break;
            }
            catch (cause) {
                if (isAborted(callerSignal))
                    throw cause;
                lastError = cause;
                const code = causeCode(cause);
                if (attempt === 0 && !opSignal.aborted && code !== undefined && RETRYABLE_NETWORK_CODES.has(code)) {
                    await sleep(300, opSignal).catch((sleepErr) => {
                        if (isAborted(callerSignal))
                            throw sleepErr;
                        throw requestFailure(sleepErr, url);
                    });
                    continue;
                }
                throw requestFailure(cause, url);
            }
        }
        if (response === undefined)
            throw requestFailure(lastError, url);
        if (response.status === 304 && cached !== undefined) {
            void response.body?.cancel().catch(() => undefined);
            const replayHeaders = new Headers(cached.headers);
            return { body: cached.body, headers: replayHeaders };
        }
        if (response.status >= 300 && response.status < 400) {
            if (cacheable && cached !== undefined)
                this.etagCache.delete(cacheKey);
            void response.body?.cancel().catch(() => undefined);
            throw new GithubError(formatRedirectRefusedMessage(response.status, url, response.headers), 'GITHUB_REDIRECT_REFUSED', { statusCode: response.status });
        }
        if (response.status < 200 || response.status >= 300) {
            if (cacheable && cached !== undefined && (response.status === 401 || response.status === 404 || response.status === 410)) {
                this.etagCache.delete(cacheKey);
            }
            const errorText = await readErrorBodySnippet(response, GITHUB_ERROR_BODY_MAX_BYTES, url, callerSignal);
            const err = httpError(response.status, parseErrorBodySnippet(errorText), response.headers);
            if (cacheable && cached !== undefined && response.status === 403 && err.code !== 'GITHUB_RATE_LIMITED') {
                this.etagCache.delete(cacheKey);
            }
            throw err;
        }
        const { text: rawText, bytes: rawBytes } = await readResponseTextWithLimit(response, GITHUB_JSON_RESPONSE_MAX_BYTES, url, callerSignal);
        let body;
        try {
            body = JSON.parse(rawText);
        }
        catch (cause) {
            throw new GithubError('github response was not JSON (HTTP ' + response.status + ')', 'GITHUB_BAD_RESPONSE', { cause, statusCode: response.status });
        }
        if (cacheable) {
            const etag = response.headers.get('etag')?.trim();
            if (etag !== undefined && etag.length > 0) {
                const preservedHeaders = [];
                for (const hName of ['link', 'x-github-request-id', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset']) {
                    const val = response.headers.get(hName);
                    if (val !== null)
                        preservedHeaders.push([hName, val]);
                }
                this.etagCache.set(cacheKey, {
                    etag,
                    body,
                    headers: preservedHeaders,
                    bytes: rawBytes,
                });
            }
            else {
                this.etagCache.delete(cacheKey);
            }
        }
        return { body, headers: response.headers };
    }
    /**
     * Stream raw file bytes via `application/vnd.github.raw+json` while strictly
     * refusing redirects, enforcing a live byte ceiling (`maxBytes`), and aborting
     * early on binary payloads.
     */
    async requestRawFile(path, params, maxBytes, callerSignal, sharedSignal) {
        const url = buildApiUrl(this.apiBaseUrl(), path, params);
        const opSignal = sharedSignal ?? createOperationSignal(this.operationTimeoutMs(), callerSignal);
        let rawToken;
        try {
            rawToken = await this.resolveToken(opSignal);
        }
        catch (err) {
            if (isAborted(callerSignal))
                throw err;
            if (isAborted(opSignal))
                throw requestFailure(err, url);
            throw err;
        }
        const effectiveToken = this.assertCredentialTransport(url, rawToken);
        const ua = this.options.userAgent?.trim();
        const headers = {
            accept: 'application/vnd.github.raw+json',
            'x-github-api-version': '2022-11-28',
            'user-agent': ua !== undefined && ua.length > 0 ? ua : GITHUB_DEFAULT_USER_AGENT,
        };
        if (effectiveToken !== undefined && effectiveToken.length > 0)
            headers.authorization = 'Bearer ' + effectiveToken;
        let response;
        let lastError;
        for (let attempt = 0; attempt < 2; attempt++) {
            if (isAborted(callerSignal))
                throw callerSignal.reason;
            try {
                response = await fetch(url, { signal: opSignal, redirect: 'manual', headers });
                break;
            }
            catch (cause) {
                if (isAborted(callerSignal))
                    throw cause;
                lastError = cause;
                const code = causeCode(cause);
                if (attempt === 0 && !opSignal.aborted && code !== undefined && RETRYABLE_NETWORK_CODES.has(code)) {
                    await sleep(300, opSignal).catch((sleepErr) => {
                        if (isAborted(callerSignal))
                            throw sleepErr;
                        throw requestFailure(sleepErr, url);
                    });
                    continue;
                }
                throw requestFailure(cause, url);
            }
        }
        if (response === undefined)
            throw requestFailure(lastError, url);
        if (response.status >= 300 && response.status < 400) {
            void response.body?.cancel().catch(() => undefined);
            throw new GithubError(formatRedirectRefusedMessage(response.status, url, response.headers), 'GITHUB_REDIRECT_REFUSED', { statusCode: response.status });
        }
        if (response.status < 200 || response.status >= 300) {
            const errorText = await readErrorBodySnippet(response, GITHUB_ERROR_BODY_MAX_BYTES, url, callerSignal);
            throw httpError(response.status, parseErrorBodySnippet(errorText), response.headers);
        }
        return readRawFileResponse(response, maxBytes, url, callerSignal);
    }
}
