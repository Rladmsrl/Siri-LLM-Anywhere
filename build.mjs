import {build} from "esbuild";
import {readFileSync, writeFileSync} from "node:fs";
import {Script} from "node:vm";
import {IMAGE_HOST, OAUTH_HOST, PATTERNS, SIRI_HOST} from "./src/constants.mjs";
import {PROVIDERS} from "./src/providers.mjs";

const version = JSON.parse(readFileSync("package.json")).version;
const title = "Siri-LLM Anywhere";
const notice = ["LICENSE", "NOTICE"].map(f => readFileSync(f, "utf8").trim()).join("\n\n");
const rows = [
  ...notice.split("\n").map(line => line ? "# " + line : "#"),
  "name = Siri-LLM",
  "hostname = " + [SIRI_HOST,OAUTH_HOST,IMAGE_HOST].join(", ")
];
for (const [target,entry] of Object.entries({request:"main", account:"account", image:"serve-image", web:"web"})) {
  const {outputFiles} = await build({
    entryPoints:["src/entry.mjs"], bundle:true, write:false, minify:true,
    platform:"browser", target:"es2022", format:"iife", globalName:"SiriLLM",
    alias:{target:"./src/" + entry + ".mjs"},
    define:{__SIRI_LLM_VERSION__:JSON.stringify(version),METHOD:JSON.stringify(target === "request" ? "POST" : target === "image" ? "GET" : "*")},
    footer:{js:"async function process(ctx) { await SiriLLM.handle(ctx); }"}
  });
  const source = outputFiles[0].text;
  new Script(source);
  const pattern = PATTERNS[target].replace(/\\\//g,"/").replace(/(com)(?=\/|\(\?:\/)/,"$1(?::443)?");
  if (pattern.includes(",")) throw Error("Invalid CSV field");
  new RegExp(pattern);
  rows.push("0, 100, " + pattern + ", " + Buffer.from(source).toString("base64"));
}
rows.push("[Parameter]");
function param(name,label,help="",initial="",values) {
  const fields = [values ? 1 : 0, 0, name, label+" ("+name+")", help, initial];
  if (values) fields.push("[" + values.join(", ") + "]");
  rows.push(fields.map(x => /[",\r\n]/.test(x) ? '"'+String(x).replaceAll('"','""')+'"' : x).join(", ").trimEnd());
}
param("EnablePanel","网页设置","关闭后通过原生参数配置","1",["0","1"]);
param("Provider","对话服务","只需填写所选服务对应的参数","relay",["relay","openai","deepseek","claude","gemini","grok"]);
param("RelayURL","中转地址","HTTPS 地址，通常以 /v1 结尾");
param("RelayKey","中转密钥","只填你信任的中转所需密钥");
param("RelayModel","中转模型","填写服务商给出的模型 ID");
param("RelayFormat","中转协议","openai 对应 Chat Completions","openai",["openai","responses","anthropic"]);
for (const [id,{arg,label,model}] of Object.entries(PROVIDERS)) {
  if (id === "relay") continue;
  param(arg+"Key",label+" 密钥","仅用于该官方 API");
  param(arg+"Model",label+" 模型","按账号实际支持的模型填写",model);
}
for (const [key,label] of [["Chat","Siri 对话"],["Compose","写作工具"],["Vision","视觉智能"],["Account","账号信息显示"]]) {
  param("Enable"+key,label,"1 启用，0 交回千问",key==="Chat"?"1":"0",["0","1"]);
}
param("SystemPrompt","对话提示词","空白使用默认提示");
param("ComposePrompt","撰写提示词");
param("VisionPrompt","识图提示词");
param("MaxTokens","最大输出 token","留空使用模型默认值");
param("Timeout","超时秒数","10 到 30 秒，单次请求空闲上限","30");
param("ImageProvider","绘图服务","需对话模型支持工具调用","off",["off","relay","openai","gemini","grok"]);
param("ImageModel","绘图模型","选择 relay 时必填");
param("ImageHost","图片下载域名","仅 URL 结果需要，填写可信的精确主机名");
param("AccountText","账号显示文字","仅开启账号信息显示时生效","{model} · {balance}");
param("RecoveryKey","网页备份恢复码","可选。填入面板生成的 64 位随机恢复码并另行保管。请勿使用 API 密钥。");
param("FallbackOnError","异常时使用原生对话","填 1 允许网页存储读取失败时用原生对话参数。请先核对地址。","0",["0","1"]);
const rules = rows.join("\n")+"\n";
const groups=Object.entries(PROVIDERS).filter(([id])=>id!=="relay").map(([id,p])=>["[Routing]","name = "+p.label+" API","2, "+new URL(p.baseURL).hostname,""].join("\n"));
const mod = ["[Module]","name = "+title,"description = v"+version+" · 停用 Siri-Check 后，从设置 → 千问 → 反馈与申诉打开面板。","",...groups,"[MITM]",rules].join("\n");
if (Buffer.byteLength(mod) > 600000) throw Error("Check module sync limit");
for (const [ext,data] of [["amrs",rules], ["amod",mod]]) {
  writeFileSync("Siri-LLM."+ext,data);
  console.log(ext,Buffer.byteLength(data),"bytes");
}
