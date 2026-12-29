/**
 * Low-level HTTP transport helpers for GitHub REST requests: dynamic token
 * resolution (with safe non-blocking regular-file reads), bounded ETag/304 LRU
 * caching, streaming byte ceilings, early binary abort on raw file streams,
 * UTF-16/UTF-8 text decoding, and structured HTTP/network error mapping.
 */
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GithubError } from "./types.js";
/** Default API base URL. */
export const GITHUB_DEFAULT_BASE_URL = 'https://api.github.com';
/** Default User-Agent header (GitHub requires one). */
export const GITHUB_DEFAULT_USER_AGENT = 'dsh-github';
/** Default per-request timeout (ms). */
export const GITHUB_DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
/** Maximum Node.js 32-bit signed timer delay (ms) accepted by AbortSignal.timeout. */
export const GITHUB_MAX_TIMEOUT_MS = 2_147_483_647;
/** Ceiling for streaming raw file downloads when `/contents` omits base64 (>1 MB). */
export const GITHUB_RAW_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** Ceiling for streaming JSON API response reads (25 MiB). */
export const GITHUB_JSON_RESPONSE_MAX_BYTES = 25 * 1024 * 1024;
/** Maximum bytes read from non-2xx error bodies before cancelling the stream (64 KiB). */
export const GITHUB_ERROR_BODY_MAX_BYTES = 64 * 1024;
/** Maximum allowed size for a `tokenFile` (4 KiB) to prevent accidental large-file reads. */
export const GITHUB_TOKEN_FILE_MAX_BYTES = 4 * 1024;
/** Default bounded ETag cache entry ceiling. */
export const GITHUB_ETAG_CACHE_MAX_ENTRIES = 100;
/** Default bounded ETag cache total estimated byte ceiling (12 MiB). */
export const GITHUB_ETAG_CACHE_MAX_BYTES = 12 * 1024 * 1024;
const GITHUB_ETAG_SINGLE_ENTRY_MAX_BYTES = 2 * 1024 * 1024;
const BINARY_PROBE_BYTES = 8192;
/** Slice text to at most maxChars UTF-16 code units without splitting a surrogate pair. */
export function safeSlice(text, maxChars) {
    if (maxChars <= 0)
        return '';
    if (text.length <= maxChars)
        return text;
    const last = text.charCodeAt(maxChars - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
        return text.slice(0, maxChars - 1);
    }
    return text.slice(0, maxChars);
}
/** Clamp a timeout budget into a safe Node.js timer integer range `[1, GITHUB_MAX_TIMEOUT_MS]`. */
export function clampTimeoutMs(rawMs) {
    if (rawMs === undefined || !Number.isFinite(rawMs))
        return GITHUB_DEFAULT_REQUEST_TIMEOUT_MS;
    const floored = Math.floor(rawMs);
    if (floored < 1)
        return 1;
    if (floored > GITHUB_MAX_TIMEOUT_MS)
        return GITHUB_MAX_TIMEOUT_MS;
    return floored;
}
/** Combine an optional caller AbortSignal with an operation-wide timeout deadline. */
export function createOperationSignal(timeoutMs, callerSignal) {
    const timeoutSignal = AbortSignal.timeout(clampTimeoutMs(timeoutMs));
    return callerSignal === undefined ? timeoutSignal : AbortSignal.any([callerSignal, timeoutSignal]);
}
/** Expand a leading `~` or `~/` (or `~\`) segment against the current user's home directory. */
export function expandTildePath(filePath) {
    if (filePath === '~')
        return homedir();
    if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
        return join(homedir(), filePath.slice(2));
    }
    return filePath;
}
/** Validate a resolved Bearer token to keep multiline/non-ASCII values out of HTTP headers. */
export function assertValidTokenValue(raw, source) {
    const trimmed = raw.trim();
    if (trimmed.length === 0)
        return '';
    if (!/^[\x21-\x7e]+$/.test(trimmed)) {
        throw new GithubError('github token from ' + source + ' must be a single-line printable ASCII token without spaces or control characters', 'GITHUB_BAD_REQUEST');
    }
    return trimmed;
}
function isAborted(signal) {
    return signal?.aborted === true;
}
/**
 * Safely read a `tokenFile` without TOCTOU or device/FIFO hangs:
 * - Uses `O_RDONLY | O_NONBLOCK` (where supported) + `fh.stat()` to verify a regular file.
 * - `ENOENT` / `ENOTDIR` fall through gracefully (returns `undefined`) so optional paths remain usable.
 * - Non-regular files (directories, FIFOs, devices, sockets), `EACCES`/`EPERM`, files > 4 KiB,
 *   or invalid characters fail closed with `GITHUB_BAD_REQUEST`.
 */
export async function readTokenFileSafely(filePath, signal) {
    if (isAborted(signal))
        throw signal.reason;
    const resolvedPath = expandTildePath(filePath);
    const openFlags = typeof fsConstants.O_NONBLOCK === 'number'
        ? (fsConstants.O_RDONLY | fsConstants.O_NONBLOCK)
        : fsConstants.O_RDONLY;
    let fh;
    try {
        fh = await open(resolvedPath, openFlags);
    }
    catch (error) {
        const code = errorCode(error);
        if (code === 'ENOENT' || code === 'ENOTDIR') {
            return undefined;
        }
        if (code === 'EISDIR') {
            throw new GithubError('github tokenFile must point to a regular file, not a directory', 'GITHUB_BAD_REQUEST', { cause: error });
        }
        if (code === 'EACCES' || code === 'EPERM') {
            throw new GithubError('github tokenFile is not readable due to file permissions (' + code + ')', 'GITHUB_BAD_REQUEST', { cause: error });
        }
        throw new GithubError('github tokenFile could not be opened' + (code !== undefined ? ' (' + code + ')' : ''), 'GITHUB_BAD_REQUEST', { cause: error });
    }
    try {
        if (isAborted(signal))
            throw signal.reason;
        const st = await fh.stat();
        if (!st.isFile()) {
            throw new GithubError('github tokenFile must be a regular file (directories, FIFOs, sockets, and device files are forbidden)', 'GITHUB_BAD_REQUEST');
        }
        if (st.size > GITHUB_TOKEN_FILE_MAX_BYTES) {
            throw new GithubError('github tokenFile exceeds maximum size of ' + String(GITHUB_TOKEN_FILE_MAX_BYTES) + ' bytes', 'GITHUB_BAD_REQUEST');
        }
        const buf = Buffer.allocUnsafe(GITHUB_TOKEN_FILE_MAX_BYTES + 1);
        let total = 0;
        while (total < buf.length) {
            if (isAborted(signal))
                throw signal.reason;
            const { bytesRead } = await fh.read(buf, total, buf.length - total, total);
            if (bytesRead === 0)
                break;
            total += bytesRead;
            if (total > GITHUB_TOKEN_FILE_MAX_BYTES) {
                throw new GithubError('github tokenFile exceeds maximum size of ' + String(GITHUB_TOKEN_FILE_MAX_BYTES) + ' bytes', 'GITHUB_BAD_REQUEST');
            }
        }
        const rawText = buf.subarray(0, total).toString('utf8').replace(/^\uFEFF/, '');
        const validated = assertValidTokenValue(rawText, 'tokenFile');
        return validated.length > 0 ? validated : undefined;
    }
    finally {
        await fh.close().catch(() => undefined);
    }
}
/** Bounded in-memory LRU cache keyed by auth fingerprint + accept + URL. */
export class EtagLruCache {
    store = new Map();
    maxEntries;
    maxBytes;
    currentBytes = 0;
    constructor(maxEntries = GITHUB_ETAG_CACHE_MAX_ENTRIES, maxBytes = GITHUB_ETAG_CACHE_MAX_BYTES) {
        this.maxEntries = Math.max(0, maxEntries);
        this.maxBytes = Math.max(0, maxBytes);
    }
    get enabled() {
        return this.maxEntries > 0 && this.maxBytes > 0;
    }
    get size() {
        return this.store.size;
    }
    get totalBytes() {
        return this.currentBytes;
    }
    clear() {
        this.store.clear();
        this.currentBytes = 0;
    }
    delete(key) {
        const existing = this.store.get(key);
        if (existing !== undefined) {
            this.currentBytes -= existing.bytes;
            this.store.delete(key);
        }
    }
    get(key) {
        if (!this.enabled)
            return undefined;
        const entry = this.store.get(key);
        if (entry === undefined)
            return undefined;
        this.store.delete(key);
        this.store.set(key, entry);
        return entry;
    }
    set(key, entry) {
        if (!this.enabled)
            return;
        // Always invalidate any stale entry for this key first, even if the new response is too large to cache.
        this.delete(key);
        if (entry.bytes > GITHUB_ETAG_SINGLE_ENTRY_MAX_BYTES || entry.bytes > this.maxBytes)
            return;
        while (this.store.size > 0 &&
            (this.store.size >= this.maxEntries || this.currentBytes + entry.bytes > this.maxBytes)) {
            const oldestKey = this.store.keys().next().value;
            if (oldestKey === undefined)
                break;
            this.delete(oldestKey);
        }
        this.store.set(key, entry);
        this.currentBytes += entry.bytes;
    }
}
/** Compute a short non-reversible SHA-256 fingerprint for cache key isolation. */
export function authFingerprint(token) {
    if (token === undefined || token.length === 0)
        return 'anon';
    return createHash('sha256').update(token).digest('hex').slice(0, 16);
}
/** Build the structured message for refused 3xx responses, surfacing same-origin HTTPS rename hints safely. */
export function formatRedirectRefusedMessage(status, requestUrl, headers) {
    const base = 'github refused a redirect (HTTP ' + String(status) + ') from ' + requestUrl.host;
    if (requestUrl.protocol !== 'https:' || (status !== 301 && status !== 302 && status !== 307 && status !== 308)) {
        return base;
    }
    const location = headers.get('location')?.trim();
    if (location === undefined || location.length === 0)
        return base;
    try {
        const target = new URL(location, requestUrl);
        if (target.origin === requestUrl.origin && target.protocol === 'https:') {
            return base + '; same-origin target: ' + target.pathname + ' (the repository may have been renamed or moved)';
        }
    }
    catch {
        // Ignore malformed Location headers.
    }
    return base;
}
/** Transient socket-reset error codes safe for one fast retry (black-hole timeouts are excluded). */
export const RETRYABLE_NETWORK_CODES = new Set([
    'ECONNRESET',
    'EPIPE',
    'UND_ERR_SOCKET',
]);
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
function errorCode(value) {
    if (typeof value !== 'object' || value === null)
        return undefined;
    const code = value.code;
    return typeof code === 'string' && code.length > 0 ? code : undefined;
}
/**
 * Unwrap nested `cause` chains and Node 20+/24 dual-stack `AggregateError.errors`
 * to locate the most diagnostic error code (prioritizing TLS interception codes).
 */
export function causeCode(cause) {
    const visited = new Set();
    const queue = [{ node: cause, depth: 0 }];
    let fallbackCode;
    while (queue.length > 0) {
        const item = queue.shift();
        const { node, depth } = item;
        if (depth > 8 || typeof node !== 'object' || node === null || visited.has(node))
            continue;
        visited.add(node);
        const code = errorCode(node);
        if (code !== undefined) {
            if (TLS_INTERCEPTION_CODES.has(code))
                return code;
            if (fallbackCode === undefined)
                fallbackCode = code;
        }
        const rec = node;
        if (rec.cause !== undefined) {
            queue.push({ node: rec.cause, depth: depth + 1 });
        }
        if (Array.isArray(rec.errors)) {
            for (const sub of rec.errors) {
                queue.push({ node: sub, depth: depth + 1 });
            }
        }
    }
    return fallbackCode;
}
/** Cancellable delay helper used between transient socket retries. */
export function sleep(ms, signal) {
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
/** Map a network/TLS failure into a structured GithubError. */
export function requestFailure(cause, url) {
    const code = causeCode(cause);
    if (code !== undefined && TLS_INTERCEPTION_CODES.has(code)) {
        return new GithubError('github request failed: the HTTPS connection to ' + url.host + ' was intercepted (' + code + '). ' +
            'A proxy, antivirus scanner, or a local GitHub accelerator is re-signing the connection with its own root certificate, ' +
            'and this runtime trusts only its built-in CA list, not the OS certificate store. ' +
            'Either make the runtime trust that root CA (start it with NODE_EXTRA_CA_CERTS pointing at the exported PEM, ' +
            'or NODE_OPTIONS=--use-system-ca; never put NODE_OPTIONS or NODE_EXTRA_CA_CERTS in ~/.dsh/.env), or point baseUrl at an endpoint you control.', 'GITHUB_TLS_UNTRUSTED', { cause });
    }
    const detail = code === undefined ? String(cause) : String(cause) + ' [' + code + ']';
    return new GithubError('github request failed: ' + detail, 'GITHUB_REQUEST_FAILED', { cause });
}
/**
 * Stream a 2xx Response body as UTF-8 text while enforcing a hard byte ceiling.
 * Uses incremental TextDecoder streaming to avoid duplicating large raw byte buffers in memory.
 */
export async function readResponseTextWithLimit(response, maxBytes, url, callerSignal) {
    const rawLen = response.headers.get('content-length');
    if (rawLen !== null && rawLen.trim().length > 0) {
        const declaredLen = Number(rawLen);
        if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
            void response.body?.cancel().catch(() => undefined);
            throw new GithubError('github response size (' + String(declaredLen) + ' bytes) exceeded maximum limit (' + String(maxBytes) + ' bytes)', 'GITHUB_BAD_RESPONSE', { statusCode: response.status });
        }
    }
    if (response.body === null) {
        let text;
        try {
            text = await response.text();
        }
        catch (cause) {
            if (callerSignal?.aborted === true)
                throw cause;
            throw requestFailure(cause, url);
        }
        const bytes = Buffer.byteLength(text, 'utf8');
        if (bytes > maxBytes) {
            throw new GithubError('github response exceeded maximum size limit (' + String(maxBytes) + ' bytes)', 'GITHUB_BAD_RESPONSE', { statusCode: response.status });
        }
        return { text, bytes };
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const parts = [];
    let received = 0;
    let finished = false;
    try {
        while (true) {
            let chunk;
            try {
                chunk = await reader.read();
            }
            catch (cause) {
                if (callerSignal?.aborted === true)
                    throw cause;
                throw requestFailure(cause, url);
            }
            if (chunk.done) {
                finished = true;
                break;
            }
            const value = chunk.value;
            if (value === undefined || value.byteLength === 0)
                continue;
            received += value.byteLength;
            if (received > maxBytes) {
                throw new GithubError('github response stream exceeded maximum size limit (' + String(maxBytes) + ' bytes)', 'GITHUB_BAD_RESPONSE', { statusCode: response.status });
            }
            parts.push(decoder.decode(value, { stream: true }));
        }
    }
    finally {
        if (!finished)
            await reader.cancel().catch(() => undefined);
    }
    const tail = decoder.decode();
    if (tail.length > 0)
        parts.push(tail);
    return { text: parts.join(''), bytes: received };
}
/**
 * Read at most `maxBytes` (default 64 KiB) from a non-2xx error response body and cancel
 * the remainder immediately, preserving original HTTP status semantics (429/403/404/502)
 * without OOM risk even on multi-megabyte gateway error pages.
 */
export async function readErrorBodySnippet(response, maxBytes, url, callerSignal) {
    if (response.body === null) {
        let text;
        try {
            text = await response.text();
        }
        catch (cause) {
            if (callerSignal?.aborted === true)
                throw cause;
            throw requestFailure(cause, url);
        }
        if (Buffer.byteLength(text, 'utf8') <= maxBytes)
            return text;
        return Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const parts = [];
    let received = 0;
    let finished = false;
    try {
        while (received < maxBytes) {
            let chunk;
            try {
                chunk = await reader.read();
            }
            catch (cause) {
                if (callerSignal?.aborted === true)
                    throw cause;
                throw requestFailure(cause, url);
            }
            if (chunk.done) {
                finished = true;
                break;
            }
            const value = chunk.value;
            if (value === undefined || value.byteLength === 0)
                continue;
            const remaining = maxBytes - received;
            if (value.byteLength >= remaining) {
                parts.push(decoder.decode(value.subarray(0, remaining), { stream: false }));
                received += remaining;
                break;
            }
            parts.push(decoder.decode(value, { stream: true }));
            received += value.byteLength;
        }
    }
    finally {
        if (!finished)
            await reader.cancel().catch(() => undefined);
    }
    if (finished) {
        const tail = decoder.decode();
        if (tail.length > 0)
            parts.push(tail);
    }
    return parts.join('');
}
/** Parse a bounded non-2xx error text snippet into a JSON object or plain-text `{ message }`. */
export function parseErrorBodySnippet(rawText) {
    if (rawText.length === 0)
        return {};
    try {
        return JSON.parse(rawText);
    }
    catch {
        const snippet = safeSlice(rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), 160);
        return snippet.length > 0 ? { message: snippet } : {};
    }
}
function hasBinaryNulByte(bytes, limit = BINARY_PROBE_BYTES, start = 0) {
    const probeLen = Math.min(bytes.length, limit);
    for (let i = start; i < probeLen; i++) {
        if (bytes[i] === 0)
            return true;
    }
    return false;
}
function hasUtf16BomPrefix(prefix, len) {
    if (len < 2)
        return undefined;
    const b0 = prefix[0];
    const b1 = prefix[1];
    if (b0 === 0xff && b1 === 0xfe) {
        const isUtf32Le = len >= 4 && prefix[2] === 0x00 && prefix[3] === 0x00;
        return isUtf32Le ? undefined : 'utf-16le';
    }
    if (b0 === 0xfe && b1 === 0xff) {
        return 'utf-16be';
    }
    return undefined;
}
/**
 * Decode file bytes as UTF-16 (when carrying a valid UTF-16 LE/BE BOM without embedded NULs)
 * or UTF-8 (stripping leading UTF-8 BOM), omitting genuine binary payloads.
 */
export function decodeTextBytes(bytes) {
    if (bytes.length === 0)
        return { isBinary: false, content: '' };
    if (bytes.length >= 2 && bytes.length % 2 === 0) {
        const utf16Encoding = hasUtf16BomPrefix(bytes, bytes.length);
        if (utf16Encoding !== undefined) {
            try {
                const decoded = new TextDecoder(utf16Encoding, { fatal: true }).decode(bytes);
                if (!decoded.includes('\u0000')) {
                    return { isBinary: false, content: decoded };
                }
            }
            catch {
                // Invalid UTF-16 sequences fall through to binary detection.
            }
            return { isBinary: true, content: '' };
        }
    }
    if (hasBinaryNulByte(bytes)) {
        return { isBinary: true, content: '' };
    }
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
    return { isBinary: false, content: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text };
}
/**
 * Stream a raw file Response up to `maxBytes`, aborting early as soon as the leading
 * 8 KiB probe confirms a non-UTF-16 binary payload (`0x00` byte).
 */
export async function readRawFileResponse(response, maxBytes, url, callerSignal) {
    const contentEncoding = response.headers.get('content-encoding')?.trim().toLowerCase();
    const isUnencoded = contentEncoding === undefined || contentEncoding.length === 0 || contentEncoding === 'identity';
    const rawLen = response.headers.get('content-length');
    let reportedSize;
    if (rawLen !== null && rawLen.trim().length > 0) {
        const declaredLen = Number(rawLen);
        if (Number.isFinite(declaredLen) && declaredLen >= 0) {
            if (isUnencoded)
                reportedSize = declaredLen;
            if (declaredLen > maxBytes) {
                void response.body?.cancel().catch(() => undefined);
                throw new GithubError('github file exceeds raw download ceiling (' + String(Math.round(maxBytes / 1024 / 1024)) + ' MB)', 'GITHUB_FILE_TOO_LARGE');
            }
        }
    }
    if (response.body === null) {
        return { isBinary: false, bytes: new Uint8Array(0), ...(reportedSize === undefined ? {} : { reportedSize }) };
    }
    const reader = response.body.getReader();
    const chunks = [];
    const probe = new Uint8Array(BINARY_PROBE_BYTES);
    let probeFilled = 0;
    let probeScanned = 0;
    let probeChecked = false;
    let mayBeUtf16 = false;
    let received = 0;
    let finished = false;
    try {
        while (true) {
            let chunk;
            try {
                chunk = await reader.read();
            }
            catch (cause) {
                if (callerSignal?.aborted === true)
                    throw cause;
                throw requestFailure(cause, url);
            }
            if (chunk.done) {
                finished = true;
                break;
            }
            const value = chunk.value;
            if (value === undefined || value.byteLength === 0)
                continue;
            received += value.byteLength;
            if (received > maxBytes) {
                throw new GithubError('github file exceeded raw download ceiling (' + String(Math.round(maxBytes / 1024 / 1024)) + ' MB)', 'GITHUB_FILE_TOO_LARGE');
            }
            if (probeFilled < BINARY_PROBE_BYTES) {
                const copyLen = Math.min(value.byteLength, BINARY_PROBE_BYTES - probeFilled);
                probe.set(value.subarray(0, copyLen), probeFilled);
                probeFilled += copyLen;
            }
            if (!probeChecked && probeFilled >= 4) {
                if (probeScanned === 0) {
                    mayBeUtf16 = hasUtf16BomPrefix(probe, probeFilled) !== undefined;
                }
                if (!mayBeUtf16 && hasBinaryNulByte(probe, probeFilled, probeScanned)) {
                    return { isBinary: true, bytes: new Uint8Array(0), ...(reportedSize === undefined ? {} : { reportedSize }) };
                }
                probeScanned = probeFilled;
                if (probeFilled >= BINARY_PROBE_BYTES)
                    probeChecked = true;
            }
            chunks.push(value);
        }
    }
    finally {
        if (!finished)
            await reader.cancel().catch(() => undefined);
    }
    const merged = new Uint8Array(received);
    let offset = 0;
    for (const part of chunks) {
        merged.set(part, offset);
        offset += part.byteLength;
    }
    return { isBinary: false, bytes: merged, ...(reportedSize === undefined ? {} : { reportedSize }) };
}
/** Detect GitHub `/contents` HTTP 403 `too_large` responses eligible for raw streaming fallback. */
export function isContentsTooLargeError(error) {
    return error instanceof GithubError &&
        error.code === 'GITHUB_FORBIDDEN' &&
        error.statusCode === 403 &&
        /too[_ ]large/i.test(error.message);
}
function asRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
}
function asRecordArray(value) {
    if (!Array.isArray(value))
        return [];
    return value.filter((item) => typeof item === 'object' && item !== null && !Array.isArray(item));
}
function nonEmptyString(value) {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}
/** Map a non-2xx HTTP status plus parsed error body into a structured GithubError. */
export function httpError(status, body, headers) {
    const record = asRecord(body);
    const message = nonEmptyString(record.message) ?? '';
    const hasTooLargeCode = asRecordArray(record.errors).some(e => e.code === 'too_large');
    const tooLargeTag = hasTooLargeCode && !/too[_ ]large/i.test(message) ? ' [too_large]' : '';
    const detail = (message.length > 0 ? ': ' + message : '') + tooLargeTag;
    let rateInfo = '';
    if ((status === 403 || status === 429) && headers !== undefined) {
        const parts = [];
        const retryAfter = headers.get('retry-after');
        if (retryAfter !== null && retryAfter.trim().length > 0) {
            parts.push('retry-after=' + retryAfter.trim() + 's');
        }
        const remaining = headers.get('x-ratelimit-remaining');
        const reset = headers.get('x-ratelimit-reset');
        if (remaining !== null) {
            const resetDate = reset !== null && /^\d+$/.test(reset) ? new Date(Number(reset) * 1000) : undefined;
            const resetText = resetDate !== undefined && Number.isFinite(resetDate.getTime())
                ? ', resets at ' + resetDate.toISOString()
                : '';
            parts.push('rate-limit remaining=' + remaining + resetText);
        }
        if (parts.length > 0)
            rateInfo = ' [' + parts.join('; ') + ']';
    }
    const remaining = headers?.get('x-ratelimit-remaining')?.trim();
    const retryAfter = headers?.get('retry-after')?.trim();
    const isRateLimited403 = status === 403 && (remaining === '0' ||
        (retryAfter !== undefined && retryAfter.length > 0) ||
        /rate limit|abuse detection/i.test(message));
    switch (status) {
        case 401: return new GithubError('github requires authentication for this data' + detail + '; configure tokenFile or set a read-only GITHUB_TOKEN in ~/.dsh/.env', 'GITHUB_UNAUTHORIZED', { statusCode: status });
        case 403:
            if (isRateLimited403) {
                return new GithubError('github rate limit exceeded (HTTP 403)' + detail + rateInfo, 'GITHUB_RATE_LIMITED', { statusCode: status });
            }
            return new GithubError('github denied the request (permissions or access restricted)' + detail + rateInfo, 'GITHUB_FORBIDDEN', { statusCode: status });
        case 404: return new GithubError('github could not find the requested resource' + detail, 'GITHUB_NOT_FOUND', { statusCode: status });
        case 422: return new GithubError('github rejected the request (HTTP 422)' + detail, 'GITHUB_API_ERROR', { statusCode: status });
        case 429: return new GithubError('github rate limit exceeded (HTTP 429)' + detail + rateInfo, 'GITHUB_RATE_LIMITED', { statusCode: status });
        default: return new GithubError('github API error ' + status + detail, 'GITHUB_API_ERROR', { statusCode: status });
    }
}
