/** Size limits of what the backend accepts. */

/** Ingest caps: total bytes, total files (entries), and the markdown source size. Injectable for tests. */
export const LIMITS = Object.freeze({
  maxBytes: 512 * 1024 * 1024,
  maxFiles: 20_000,
  maxMarkdownBytes: 4 * 1024 * 1024,
});

/** The MCP request body, which carries show_artifact's HTML. Above cc's own 8 MB request limit, so cc's refusal is the one an agent sees. */
export const MCP_BODY_LIMIT = '16mb';
