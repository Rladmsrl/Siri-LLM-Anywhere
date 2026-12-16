// Only emit fixed diagnostic messages. Never log headers, model responses or keys.
export const log = {
  debug() {}, info() {},
  warn() { Anywhere.log.warning("Siri-LLM: request or cache warning"); },
  error() { Anywhere.log.error("Siri-LLM: processing failed"); }
};
export function complete({response}) {
  if (!response) return;
  Anywhere.respond({status: response.status, headers: Object.entries(response.headers), body: response.body});
}
