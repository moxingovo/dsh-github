/**
 * Vocabulary for the dsh-github plugin: repository, issue, and code search,
 * repository, issue, and release details, issue comments, directory listings,
 * and file content over the public GitHub REST API.
 */
/** Complete machine-routable error code vocabulary emitted by this plugin. */
export const GITHUB_ERROR_CODES = [
    'GITHUB_API_ERROR',
    'GITHUB_BAD_REQUEST',
    'GITHUB_BAD_RESPONSE',
    'GITHUB_FILE_TOO_LARGE',
    'GITHUB_FORBIDDEN',
    'GITHUB_NOT_FOUND',
    'GITHUB_RATE_LIMITED',
    'GITHUB_REDIRECT_REFUSED',
    'GITHUB_REQUEST_FAILED',
    'GITHUB_TLS_UNTRUSTED',
    'GITHUB_UNAUTHORIZED',
];
/**
 * Typed plugin error with a machine-routable error code union and chained cause.
 */
export class GithubError extends Error {
    /** Machine-routable error code. */
    code;
    /** The HTTP status the API answered with, when one applied. */
    statusCode;
    constructor(message, code, options = {}) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause });
        this.name = 'GithubError';
        this.code = code;
        if (options.statusCode !== undefined)
            this.statusCode = options.statusCode;
    }
}
//# sourceMappingURL=types.js.map