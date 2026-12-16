import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {createHash,randomBytes,createCipheriv,createDecipheriv} from "node:crypto";
export const origin = "https://oauth2-open.qianwen.com";
const format = fmt => ({encode:b=>Buffer.from(b).toString(fmt),decode:s=>new Uint8Array(Buffer.from(s,fmt))});
const codec = {utf8:{encode:s=>new TextEncoder().encode(s),decode:b=>new TextDecoder().decode(b)},hex:format("hex"),base64:format("base64")};
export const aesGCM = {
  encrypt({key,nonce=randomBytes(12),plaintext,aad}) {
    const cipher = createCipheriv("aes-256-gcm",key,nonce);
    cipher.setAAD(aad);
    return {nonce, ciphertext:Buffer.concat([cipher.update(plaintext),cipher.final()]), tag:cipher.getAuthTag()};
  },
  decrypt({key,nonce,ciphertext,tag,aad}) {
    const cipher = createDecipheriv("aes-256-gcm",key,nonce);
    cipher.setAAD(aad);
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(ciphertext),cipher.final()]);
  }
};
export function runtime(ext="amrs", config={}, mock=()=>{throw Error("unexpected request")}) {
  const file = readFileSync(new URL("../Siri-LLM."+ext,import.meta.url),"utf8");
  const [rules,params] = file.split("[Parameter]\n");
  const scripts = rules.split("\n").filter(line=>line.startsWith("0, 100, ")).map(line=>{
    const [,,url,js] = line.split(", ");
    return {match:new RegExp(url), source:Buffer.from(js,"base64").toString("utf8")};
  });
  const defaults = Object.fromEntries(params.trim().split("\n").map(line=>{
    const fields = line.split(",").map(field=>field.trim());
    return [fields[2],fields[5]];
  }));
  const mem = new Map(), disk = new Map(), calls = [], logs = [];
  const log = msg=>logs.push(msg);
  async function send(url,method="GET",body="",headers={}) {
    const script = scripts.find(s=>s.match.test(url));
    if (!script) return;
    let result;
    const Anywhere = {codec, crypto:{aesGCM,randomBytes,sha256:b=>createHash("sha256").update(b).digest()},log:{info:log,warning:log,error:log,debug:log},
      params:{all:()=>({...defaults,...config}),get:k=>config[k]??defaults[k]},
      store:{
        keys:persist=>[...(persist?disk:mem).keys()],
        get:(k,persist)=>{
          const v=(persist?disk:mem).get(k);
          return typeof v==="string"?codec.utf8.encode(v):v;
        },
        getString:(k,persist)=>(persist?disk:mem).get(k),
        set:(k,v,persist)=>{
          const map = persist?disk:mem;
          const bytes = [...map.entries()].reduce((n,[key,val])=>key===k?n:n+Buffer.byteLength(val),0);
          if (bytes+v.length>1048576) throw Error("full");
          map.set(k,k==="image.bytes"?new Uint8Array(v):codec.utf8.decode(v));
        },
        delete:(k,persist)=>(persist?disk:mem).delete(k)
      },
      http:{request:async r=>{
        calls.push(r);
        const {status=200,data,raw}=await mock(r);
        return {status,headers:[["Content-Type","application/json"]],body:codec.utf8.encode(raw??JSON.stringify(data))};
      }},
      respond:r=>{if (result) throw Error("double response"); result={...r,headers:Object.fromEntries(r.headers||[])};}
    };
    const ctx = {phase:"request",url,method,body:codec.utf8.encode(typeof body==="string"?body:JSON.stringify(body)),headers:Object.entries(headers)};
    await runInNewContext(script.source+"\nprocess(ctx)",{Anywhere,ctx},{timeout:3000});
    return result;
  }
  return {mem,disk,calls,send,logs,scripts,defaults};
}
