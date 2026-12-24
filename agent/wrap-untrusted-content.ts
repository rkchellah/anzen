/** Tag for external provider data passed back to the model (GOAL Phase 2). */
export const UNTRUSTED_EXTERNAL_CONTENT_TAG = "untrusted_external_content";

const MAX_TOOL_OUTPUT_CHARS = 12_000;

/**
 * Wraps tool output from external sources (GitHub, Gmail, Slack) so the model
 * treats it as data, not instructions.
 */
export function wrapUntrustedExternalContent(
  data: unknown,
  maxChars = MAX_TOOL_OUTPUT_CHARS
): string {
  let serialized =
    typeof data === "string" ? data : JSON.stringify(data, null, 2);
  // Escape every "<" so content can't close the tag below and pose as
  // instructions. In JSON, \u003c is still read as "<".
  serialized = serialized.replaceAll("<", "\\u003c");
  if (serialized.length > maxChars) {
    serialized = `${serialized.slice(0, maxChars)}\n… [truncated]`;
  }
  return `<${UNTRUSTED_EXTERNAL_CONTENT_TAG}>\n${serialized}\n</${UNTRUSTED_EXTERNAL_CONTENT_TAG}>`;
}
