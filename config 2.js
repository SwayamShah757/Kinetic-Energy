/* config.js — optional settings.
 * chatEndpoint: URL of an LLM backend for the coach chat.
 *   Leave null to use the built-in coach.
 *   The backend receives the question, metrics, report, the user's goal and the
 *   conversation so far, and the user's age group (ageGroup). See README.md for the request/response contract.
 */
window.MOVECHAT_CONFIG = {
  chatEndpoint: null,
  timeoutMs: 15000
};
