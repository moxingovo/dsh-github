/**
 * Pure GitHub REST JSON payload mappers converting API responses into normalized
 * domain objects with consistent GHE origin fallback and segment-level URL encoding.
 */
import type { GithubCommitDetail, GithubCommitsResult, GithubCompareResult, GithubContentResult, GithubDiffFile, GithubFileResult, GithubIssueCommentsResult, GithubIssueDetail, GithubPrDetail, GithubPrFilesResult, GithubPrReviewCommentsResult, GithubReleaseDetail, GithubReleasesResult, GithubRepoDetail, GithubSearchRequest, GithubSearchResult, GithubTreeResult } from './types.js';
/** The search endpoints' hard ceiling on page size (the API maximum). */
export declare const GITHUB_SEARCH_MAX_PER_PAGE = 100;
/** GitHub Search API returns at most the first 1000 results for any query. */
export declare const GITHUB_SEARCH_RESULT_CAP = 1000;
/**
 * Map a search endpoint payload into one normalized result page.
 */
export declare function mapSearchData(data: unknown, kind: GithubSearchRequest['kind'], page: number, perPage: number): GithubSearchResult;
/** Map a repository endpoint payload into the normalized detail. */
export declare function mapRepoData(data: unknown): GithubRepoDetail;
/** Map an issue endpoint payload into the normalized detail. */
export declare function mapIssueData(data: unknown): GithubIssueDetail;
/** Map a pull request endpoint payload into the normalized detail. */
export declare function mapPrData(data: unknown): GithubPrDetail;
/** Map an array of GitHub file diff entries while skipping lockfile/minified/binary patches. */
export declare function mapDiffFiles(data: unknown, pathPrefix?: string): GithubDiffFile[];
/** Map a PR files endpoint payload into one normalized page. */
export declare function mapPrFilesData(data: unknown, owner: string, repo: string, number: number, page: number, perPage: number, headers?: Headers, pathPrefix?: string): GithubPrFilesResult;
/** Map a PR inline review comments payload into one normalized page. */
export declare function mapPrReviewCommentsData(data: unknown, owner: string, repo: string, number: number, page: number, perPage: number, headers?: Headers): GithubPrReviewCommentsResult;
/** Map a repository commits list payload into one normalized page. */
export declare function mapCommitsData(data: unknown, owner: string, repo: string, page: number, perPage: number, headers?: Headers, ref?: string, path?: string): GithubCommitsResult;
/** Map a single commit endpoint payload into normalized detail + changed files. */
export declare function mapCommitDetailData(data: unknown): GithubCommitDetail;
/** Map a compare endpoint payload (`base...head`) into normalized summary + commits + files. */
export declare function mapCompareData(data: unknown, owner: string, repo: string, base: string, head: string, webOrigin?: string): GithubCompareResult;
/** Map a recursive Git tree payload with optional path prefix and relative maxDepth filter. */
export declare function mapTreeData(data: unknown, owner: string, repo: string, ref: string, pathPrefix?: string, maxDepth?: number, webOrigin?: string): GithubTreeResult;
/** Map an issue comments endpoint payload into one normalized page. */
export declare function mapIssueCommentsData(data: unknown, owner: string, repo: string, number: number, page: number, perPage: number, headers?: Headers): GithubIssueCommentsResult;
/** Map a single release endpoint payload into the normalized detail. */
export declare function mapReleaseData(data: unknown): GithubReleaseDetail;
/** Map a releases list endpoint payload into one normalized page. */
export declare function mapReleasesData(data: unknown, owner: string, repo: string, page: number, perPage: number, headers?: Headers): GithubReleasesResult;
/**
 * Map a contents endpoint payload into either a directory listing (when the API
 * returns an array) or decoded file text.
 * @throws GithubError GITHUB_FILE_TOO_LARGE when the API omits file content.
 */
export declare function mapContentData(data: unknown, owner: string, repo: string, requestedPath: string, ref?: string, webOrigin?: string): GithubContentResult;
/**
 * Map a contents endpoint file payload into decoded text.
 * @throws GithubError GITHUB_FILE_TOO_LARGE when the API omits the content.
 */
export declare function mapFileData(data: unknown, owner: string, repo: string, ref?: string, webOrigin?: string): GithubFileResult;
