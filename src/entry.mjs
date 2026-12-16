// Each Anywhere invocation owns a fresh JS context. Only the store spans calls.
import {run} from "target";
export async function handle(ctx) {
  if (ctx.phase !== "request" || (METHOD !== "*" && ctx.method !== METHOD)) return;
  const headers = Object.fromEntries(ctx.headers);
  const body = ctx.body?.length ? Anywhere.codec.utf8.decode(ctx.body) : "";
  try {
    await run({method:ctx.method,url:ctx.url, headers, body});
  } catch {
    Anywhere.log.error("Siri-LLM: script failure");
    Anywhere.respond({status:502, body:"Siri-LLM processing error"});
  }
}
