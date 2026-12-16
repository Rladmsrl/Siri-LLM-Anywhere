// Issue one short-lived, in-memory session per top-level panel navigation.
// No secret appears in a URL. A lost MITM rule must not turn a Save into a
// plaintext upload of the draft to the remote origin.
import {ENTRY_PATH, OAUTH_HOST, PANEL_PATH} from "./constants.mjs";
import {headerOf} from "./headers.mjs";
import {complete} from "./log.mjs";
import {ApiError, handleApi} from "./web-api.mjs";
import {pageHeaders, renderPanelPage} from "./web-page.mjs";
import {SettingsError} from "./settings.mjs";
import {Storage} from "./deps.mjs";

const slot = "panel-session";
const origin = "https://" + OAUTH_HOST;
const reply = (status, body="", headers={}) => complete({response:{
  status, body, headers:{"Cache-Control":"no-store", "X-Content-Type-Options":"nosniff", ...headers}
}});

export async function run({url,method,headers,body}) {
  if (Anywhere.params.get("EnablePanel")==="0") { if(url.split("?")[0].endsWith(ENTRY_PATH))return; return reply(403,"Panel disabled"); }
  const {utf8, hex, base64} = Anywhere.codec;
  const {randomBytes, aesGCM} = Anywhere.crypto;
  const path = url.replace(/^https:\/\/[^/]+/,"").split("?")[0];
  const header = name => headerOf(headers,name);
  if (method === "GET" && [ENTRY_PATH, PANEL_PATH].includes(path)) {
    if (header("sec-fetch-dest") && header("sec-fetch-dest") !== "document") return reply(403);
    if (path === ENTRY_PATH) return reply(302,"",{Location:origin + PANEL_PATH});
    const nonce = hex.encode(randomBytes(16)).toLowerCase(), token = hex.encode(randomBytes(32)).toLowerCase();
    Storage.setItem(slot,{token,expires:Date.now()+30*60*1000,seen:[]});
    return reply(200,renderPanelPage({token,nonce}),pageHeaders(nonce,{script:true}));
  }
  if (method !== "POST" || !path.startsWith(PANEL_PATH+"api/")) return reply(404);
  if (header("origin") !== origin || (header("sec-fetch-site") && header("sec-fetch-site") !== "same-origin")) return reply(403);
  const session = Storage.getItem(slot);
  if (!session || session.expires < Date.now()) return reply(401);
  const key = hex.decode(session.token);
  const action = path.slice((PANEL_PATH+"api/").length);
  let raw, id;
  try {
    const {iv,data} = JSON.parse(body);
    const packed = base64.decode(data);
    if (packed.length < 16 || !/^[0-9a-f]{24}$/.test(iv) || session.seen.includes(iv)) return reply(401);
    raw = utf8.decode(aesGCM.decrypt({key, nonce:hex.decode(iv), aad:utf8.encode(action),
      ciphertext:packed.slice(0,-16), tag:packed.slice(-16)}));
    id = iv;
  } catch { return reply(401); }
  if (session.seen.length >= 1024) return reply(401);
  session.seen.push(id);
  Storage.setItem(slot,session);
  let result;
  try { result = await handleApi(action,raw); }
  catch (e) { result = {ok:false,error:e instanceof ApiError || e instanceof SettingsError ? e.message : "面板操作失败，请检查配置和存储空间。"}; }
  const box = aesGCM.encrypt({key,plaintext:utf8.encode(JSON.stringify(result)),aad:utf8.encode("reply:"+id)});
  return reply(200,JSON.stringify({iv:hex.encode(box.nonce), data:base64.encode(box.ciphertext),tag:base64.encode(box.tag)}),
    {"Content-Type":"application/json; charset=utf-8"});
}
