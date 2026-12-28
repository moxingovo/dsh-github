/**
 * Low-level HTTP transport helpers for GitHub REST requests: dynamic token
 * resolution (with safe non-blocking regular-file reads), bounded ETag/304 LRU
 * caching, streaming byte ceilings, early binary abort on raw file streams,
 * UTF-16/UTF-8 text decoding, and structured HTTP/network error mapping.
 */
import { GithubError } from './types.js';
/** Default API base URL. */
export declare const GITHUB_DEFAULT_BASE_URL = "https://api.github.com";
/** Default User-Agent header (GitHub requires one). */
export declare const GITHUB_DEFAULT_USER_AGENT = "dsh-github";
/** Default per-request timeout (ms). */
export declare const GITHUB_DEFAULT_REQUEST_TIMEOUT_MS = 30000;
/** Maximum Node.js 32-bit signed timer delay (ms) accepted by AbortSignal.timeout. */
export declare const GITHUB_MAX_TIMEOUT_MS = 2147483647;
/** Ceiling for streaming raw file downloads when `/contents` omits base64 (>1 MB). */
export declare const GITHUB_RAW_FILE_MAX_BYTES: number;
/** Ceiling for streaming JSON API response reads (25 MiB). */
export declare const GITHUB_JSON_RESPONSE_MAX_BYTES: number;
/** Maximum bytes read from non-2xx error bodies before cancelling the stream (64 KiB). */
export declare const GITHUB_ERROR_BODY_MAX_BYTES: number;
/** Maximum allowed size for a `tokenFile` (4 KiB) to prevent accidental large-file reads. */
export declare const GITHUB_TOKEN_FILE_MAX_BYTES: number;
/** Default bounded ETag cache entry ceiling. */
export declare const GITHUB_ETAG_CACHE_MAX_ENTRIES = 100;
/** Default bounded ETag cache total estimated byte ceiling (12 MiB). */
export declare const GITHUB_ETAG_CACHE_MAX_BYTES: number;
/** Slice text to at most maxChars UTF-16 code units without splitting a surrogate pair. */
export declare function safeSlice(text: string, maxChars: number): string;
/** Clamp a timeout budget into a safe Node.js timer integer range `[1, GITHUB_MAX_TIMEOUT_MS]`. */
export declare function clampTimeoutMs(rawMs: number | undefined): number;
/** Combine an optional caller AbortSignal with an operation-wide timeout deadline. */
export declare function createOperationSignal(timeoutMs: number, callerSignal?: AbortSignal): AbortSignal;
/** Expand a leading `~` or `~/` (or `~\`) segment against the current user's home directory. */
export declare function expandTildePath(filePath: string): string;
/** Validate a resolved Bearer token to keep multiline/non-ASCII values out of HTTP headers. */
export declare function assertValidTokenValue(raw: string, source: string): string;
/**
 * Safely read a `tokenFile` without TOCTOU or device/FIFO hangs:
 * - Uses `O_RDONLY | O_NONBLOCK` (where supported) + `fh.stat()` to verify a regular file.
 * - `ENOENT` / `ENOTDIR` fall through gracefully (returns `undefined`) so optional paths remain usable.
 * - Non-regular files (directories, FIFOs, devices, sockets), `EACCES`/`EPERM`, files > 4 KiB,
 *   or invalid characters fail closed with `GITHUB_BAD_REQUEST`.
 */
export declare function readTokenFileSafely(filePath: string, signal?: AbortSignal): Promise<string | undefined>;
export interface EtagCacheEntry {
    readonly etag: string;
    readonly body: unknown;
    readonly headers: ReadonlyArray<readonly [string, string]>;
    readonly bytes: number;
}
/** Bounded in-memory LRU cache keyed by auth fingerprint + accept + URL. */
export declare class EtagLruCache {
    private readonly store;
    private readonly maxEntries;
    private readonly maxBytes;
    private currentBytes;
    constructor(maxEntries?: number, maxBytes?: number);
    get enabled(): boolean;
    get size(): number;
    get totalBytes(): number;
    clear(): void;
    delete(key: string): void;
    get(key: string): EtagCacheEntry | undefined;
    set(key: string, entry: EtagCacheEntry): void;
}
/** Compute a short non-reversible SHA-256 fingerprint for cache key isolation. */
export declare function authFingerprint(token: string | undefined): string;
/** Build the structured message for refused 3xx responses, surfacing same-origin HTTPS rename hints safely. */
export declare function formatRedirectRefusedMessage(status: number, requestUrl: URL, headers: Headers): string;
/** Transient socket-reset error codes safe for one fast retry (black-hole timeouts are excluded). */
export declare const RETRYABLE_NETWORK_CODES: ReadonlySet<string>;
/**
 * Unwrap nested `cause` chains and Node 20+/24 dual-stack `AggregateError.errors`
 * to locate the most diagnostic error code (prioritizing TLS interception codes).
 */
export declare function causeCode(cause: unknown): string | undefined;
/** Cancellable delay helper used between transient socket retries. */
export declare function sleep(ms: number, signal?: AbortSignal): Promise<void>;
/** Map a network/TLS failure into a structured GithubError. */
export declare function requestFailure(cause: unknown, url: URL): GithubError;
/**
 * Stream a 2xx Response body as UTF-8 text while enforcing a hard byte ceiling.
 * Uses incremental TextDecoder streaming to avoid duplicating large raw byte buffers in memory.
 */
export declare function readResponseTextWithLimit(response: Response, maxBytes: number, url: URL, callerSignal?: AbortSignal): Promise<{
    readonly text: string;
    readonly bytes: number;
}>;
/**
 * Read at most `maxBytes` (default 64 KiB) from a non-2xx error response body and cancel
 * the remainder immediately, preserving original HTTP status semantics (429/403/404/502)
 * without OOM risk even on multi-megabyte gateway error pages.
 */
export declare function readErrorBodySnippet(response: Response, maxBytes: number, url: URL, callerSignal?: AbortSignal): Promise<string>;
/** Parse a bounded non-2xx error text snippet into a JSON object or plain-text `{ message }`. */
export declare function parseErrorBodySnippet(rawText: string): unknown;
/**
 * Decode file bytes as UTF-16 (when carrying a valid UTF-16 LE/BE BOM without embedded NULs)
 * or UTF-8 (stripping leading UTF-8 BOM), omitting genuine binary payloads.
 */
export declare function decodeTextBytes(bytes: Uint8Array): {
    readonly isBinary: boolean;
    readonly content: string;
};
/**
 * Stream a raw file Response up to `maxBytes`, aborting early as soon as the leading
 * 8 KiB probe confirms a non-UTF-16 binary payload (`0x00` byte).
 */
export declare function readRawFileResponse(response: Response, maxBytes: number, url: URL, callerSignal?: AbortSignal): Promise<{
    readonly isBinary: boolean;
    readonly bytes: Uint8Array;
    readonly reportedSize?: number;
}>;
/** Detect GitHub `/contents` HTTP 403 `too_large` responses eligible for raw streaming fallback. */
export declare function isContentsTooLargeError(error: unknown): boolean;
/** Map a non-2xx HTTP status plus parsed error body into a structured GithubError. */
export declare function httpError(status: number, body: unknown, headers?: Headers): GithubError;
