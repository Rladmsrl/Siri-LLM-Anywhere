import { category } from "./routing.mjs";
import { Storage } from "./deps.mjs";


/** 持久化键名：请求脚本写入，面板脚本读取（Surge 里不同脚本共享数据必须用同一个显式键名） */
const KEY = "SiriLLM";
export const CHUNK_CHARS = 720000;
export const MAX_CHUNKS = 1;
/** 请求记录最多留几条（设置面板的「最近请求」用） */
export const KEEP_HISTORY = 20;

/**
 * 读取已保存的状态。
 * @returns {{last?:object,test?:object,balance?:object,images?:{id:string,n:number}[],history?:object[],ok?:number,fail?:number,passed?:number}} 没有数据时是空对象
 */
export function readState() {
	const state = Storage.getItem(KEY, {});
	return state && typeof state === "object" ? state : {};
}

/**
 * 合并写入状态。
 * @param {object} patch 要更新的字段
 */
function patchState(patch) {
	try { Storage.setItem(KEY, { ...readState(), ...patch }); } catch { /* optional stats */ }
}

/**
 * 把一条记录放到请求记录的最前面，只留最近的 KEEP_HISTORY 条。
 * @param {object[]|undefined} history 现有的记录
 * @param {object} entry 新记录
 * @returns {object[]} 新的记录列表
 */
const pushHistory = (history, entry) => [entry, ...(Array.isArray(history) ? history : [])].slice(0, KEEP_HISTORY);

/**
 * 记录一次请求的结果，并累加成功 / 失败次数。
 * @param {{ok:boolean,kind:"text"|"image",feature?:"chat"|"compose"|"vision",provider?:string,label?:string,model?:string,ms:number,chars:number,error?:string}} result 本次结果
 */
export function recordRequest(result,args={}) {
	if(args.KeepDays==="1")try{aggregate(result,args);}catch{}
	const state = readState();
	const entry = { ...result, t: Date.now(), error: result.ok ? undefined : (Number.isInteger(result.code)?"HTTP "+result.code+" · ":"")+category(result.code) };
	patchState({
		ok: (state.ok ?? 0) + (result.ok ? 1 : 0),
		fail: (state.fail ?? 0) + (result.ok ? 0 : 1),
		last: entry,
		history: pushHistory(state.history, entry),
	});
}

/**
 * 记录一次「原样交给千问」：这一类功能在设置里关掉了。不计入成功 / 失败，只累加放行次数并留一条记录。
 * @param {"chat"|"compose"|"vision"} feature 是哪一类功能的请求
 */
export function recordPass(feature) {
	const state = readState();
	patchState({ passed: (state.passed ?? 0) + 1, history: pushHistory(state.history, { pass: true, feature, t: Date.now() }) });
}

/**
 * 记录一次「测试模型」的结果（不计入累计次数）。只存这几项，模型的回答不存。
 * @param {{ok:boolean,ms:number,provider?:string,model?:string,error?:string}} result 测试结果
 */
export function recordTest({ ok, ms, provider, model, scope, error }) {
	patchState({ test: { ok, ms, scope, provider, model, t: Date.now(), error: ok ? undefined : "测试失败" } });
}

/** 清除累计次数、放行次数、请求记录、最近一次请求和测试结果（余额缓存和已生成的图片不动） */
// Only the last result is kept in tunnel memory, separate from chat statistics.
export function recordAccount(method, outcome) {
  patchState({account:{method, outcome, t:Date.now()}});
}
export function clearAccountStatus() {
  if(readState().account) patchState({account:undefined});
}
export function resetStats() {
	Storage.removeItem("days");
	patchState({ ok: 0, fail: 0, passed: 0, account: undefined, last: undefined, test: undefined, history: undefined });
}

/**
 * 保存余额查询结果，用于一段时间内不重复请求。
 * @param {{id:string,text:string}} balance 余额文本与它属于哪个账号（服务商 + 密钥指纹）
 */
export function saveBalance(balance) {
	patchState({ balance: { ...balance, t: Date.now() } });
}

export function clearImages(){
  Storage.removeItem("image"); Storage.removeItem("image.bytes");
}
export function clearChat(){
  Storage.removeItem("voice");Storage.removeItem("SiriLLMSessions");
}
export function saveImage({id,mime,bytes}){
  if(bytes.length>720000) throw Error("图片超过 720 KB");
  clearImages();
  try {
    Anywhere.store.set("image.bytes",bytes);
    Storage.setItem("image",{id,mime,size:bytes.length,expires:Date.now()+600000});
  } catch {clearImages();throw Error("可用缓存不足，请清理会话或使用较小图片");}
}
export function imageInfo(){
  const item=Storage.getItem("image");
  if(!item)return;
  if(!item.size || item.expires<=Date.now()){clearImages();return;}
  return item;
}
export function loadImage(id){
  const info=imageInfo();
  if(info?.id!==id)return null;
  const bytes=Anywhere.store.get("image.bytes");
  return bytes?.length===info.size ? {...info,bytes}:null;
}

function day(n=0){
  const d=new Date(); d.setDate(d.getDate()-n);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
}
export function week(){
  const values=Storage.getItem("days",{});
  return Array.from({length:7},(_,i)=>({date:day(6-i),count:0,ok:0,tokens:0,metered:0,priced:0,cost:0,...values[day(6-i)]}));
}
function aggregate(result,args) {
  const history=week(), today=history.at(-1);
  today.count++;
  if(result.ok)today.ok++;
  if(result.usage){
    const {input,output}=result.usage;
    today.tokens+=input+output;today.metered++;
    if(args.PriceIn && args.PriceOut && !result.backup && result.scope===args.priceScope){
      today.cost+=(input*Number(args.PriceIn)+output*Number(args.PriceOut))/1e6;today.priced++;
    }
  }
  Storage.setItem("days",Object.fromEntries(history.map(item=>[item.date,item])));
}
