import {resolveConfig} from "./config.mjs";
import {PROVIDERS} from "./providers.mjs";
import {Storage} from "./deps.mjs";

export const tasks = {Compose:"写作",Vision:"识图",Translate:"翻译",Think:"深度思考",Backup:"备用"};
export const fields = [...Object.keys(tasks).flatMap(k=>[k+"Route",k+"Model"]), "VoiceRoute","KeepDays","AutoBackup","RetryTimeout","PriceIn","PriceOut","ImageHost","ModelPrompts"];
export const identity = (cfg,scope="chat") => {
  // Memory only. Do not send this digest to the browser.
  const text=JSON.stringify([scope,cfg.provider,cfg.baseURL,cfg.model,cfg.format,cfg.apiVersion,cfg.key,cfg.headers,cfg.body,cfg.userAgent,cfg.system,cfg.composePrompt,cfg.visionPrompt]);
  return Anywhere.codec.hex.encode(Anywhere.crypto.sha256(Anywhere.codec.utf8.encode(text)));
};
export const hostOf=cfg=>/^https:\/\/([a-z0-9.-]+(?::[0-9]+)?)(?:\/|$)/i.exec(cfg?.baseURL||"")?.[1]||"";
export function configured(args,task="",explicit="") {
  const Provider=explicit||args[task+"Route"]||args.Provider;
  const next={...args,Provider};
  const model=task && args[task+"Model"];
  if (model) {
    const prefix=PROVIDERS[Provider]?.arg || (Provider?.startsWith("custom:")?"Custom_"+Provider.slice(7)+"_":"");
    if(prefix) next[prefix+"Model"]=model;
  }
  return resolveConfig(next);
}
const aliases={gpt:"openai",chatgpt:"openai",openai:"openai",claude:"claude",gemini:"gemini",deepseek:"deepseek",grok:"grok","中转":"relay","默认":"default"};
export function route(args,feature,current,id) {
  if(feature!=="chat") return {task:feature==="compose"?"Compose":"Vision"};
  const part=current?.parts.find(p=>p.type==="text");
  const text=part?.text.trim()||"";
  const old=Storage.getItem("voice");
  const prior=args.VoiceRoute==="1" && id && old?.id===id && old.until>Date.now()?old.provider:"";
  if(args.VoiceRoute==="1"){
    const match=/^(用|使用|切换到)\s*(ChatGPT|GPT|OpenAI|Claude|Gemini|DeepSeek|Grok|中转|默认)(?![a-z0-9])[\s，,：:。！!]*(.*)$/is.exec(text);
    if(match){
      const provider=aliases[match[2].toLowerCase()];
      if(match[1]==="切换到"&&!match[3]) return {provider,command:true};
      if(match[3]) {part.text=match[3];return {provider};}
    }
  }
  if(prior) return {provider:prior};
  if(args.TranslateRoute||args.TranslateModel) {
    if(/^(请|帮我|请帮我)?(翻译|译成|把.{1,120}翻译成)/.test(text)) return {task:"Translate"};
  }
  if((args.ThinkRoute||args.ThinkModel)&&/^(请)?(深度思考|深入分析|仔细推理)/.test(text))return {task:"Think"};
  return {};
}
export function rememberRoute(id,provider) {
  if (!provider) return;
  if (provider==="default") { Storage.removeItem("voice"); return; }
  try { Storage.setItem("voice",{id,provider,until:Date.now()+600000}); } catch {}
}
export function category(code) {
  return ({401:"密钥无效",403:"权限不足",404:"检查接口或模型",408:"请求超时",429:"限流或额度不足",network:"网络失败",timeout:"请求超时",config:"检查模型配置",image:"绘图失败",reply:"响应异常"})[code]||"服务异常";
}
