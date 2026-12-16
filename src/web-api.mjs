import {normalizeRelayURL} from "./urls.mjs";
import {fields,identity,hostOf,configured,tasks} from "./routing.mjs";
import {Storage} from "./deps.mjs";
import {clearChat,clearImages,imageInfo,week} from "./state.mjs";
import { describeAccount } from "./account.mjs";
import { ARGUMENTS } from "./arguments.mjs";
import { cachedBalance, getBalance, supportsBalance } from "./balance.mjs";
import { bytesToBase64 } from "./bytes.mjs";
import { DEFAULT_COMPOSE_PROMPT } from "./compose.mjs";
import { TIMEOUT, defaultSystemPrompt, maskKey, resolveConfig, resolveImageConfig } from "./config.mjs";
import { USER_AGENT } from "./constants.mjs";
import { CUSTOM_FIELDS, FORMATS, MAX_CUSTOM, TEMPLATES, customName, parseIds, parseProviderId } from "./custom.mjs";
import { describeFeatures } from "./features.mjs";
import { generateImage, inspectImage } from "./image.mjs";
import { failureText } from "./llm.mjs";
import { isChatModel, listModels } from "./models.mjs";
import { describeEntry, describeTest } from "./panel.mjs";
import { DEFAULT_PROVIDER, PROVIDERS, resolveProviderName } from "./providers.mjs";
import {nativeReport, orphanKey} from "./native.mjs";
import { sealSettings, openSettings, recoveryStatus, sameSettings } from "./recovery.mjs";
import { clearSettings, loadArgs, readSettings, saveSettings, settingsVersion } from "./settings.mjs";
import { isSettingName, normalizeValues } from "./settings-rules.mjs";
import { clearAccountStatus, readState, recordTest, resetStats } from "./state.mjs";
import { testModel } from "./test-model.mjs";
import { DEFAULT_VISION_PROMPT } from "./vision.mjs";

/**
 * 设置面板的后端接口。每个操作是一个函数：收到一份 JSON，返回一份 JSON。
 * 面板里改了还没保存的值（草稿）会随「测试」「列出模型」一起提交，盖在已保存的设置上使用，
 * 所以可以先试、试好了再保存。密钥只进不出：接口永远不会把已保存的密钥发回面板。
 */

/** 各个操作最多等多少秒。浏览器等不到数据超过一分钟就会放弃，所以都要比 60 小 */
const WAIT = { test: 30, models: 15, draw: 30, balance: 8 };
const DRAW_PROMPT = "a baby penguin on an ice floe, flat illustration";
/** 版本号：打包时由 esbuild 换成 package.json 里的值（见 bundle-options.mjs）；直接运行源码（测试、本地预览）时没有，面板里显示「开发版」 */
const VERSION = typeof __SIRI_LLM_VERSION__ === "undefined" ? "" : __SIRI_LLM_VERSION__;

/** 请求有问题（令牌不对、内容不合规矩）。message 直接给用户看，status 是 HTTP 状态码 */
// Do not reuse a saved credential when the panel changes a destination.
function checkDestination(change) {
  const previous = loadArgs();
  for (const [name,value] of Object.entries(change)) {
    if (!/^(Relay|Custom_[\w-]+_)URL$/.test(name) || value === previous[name]) continue;
    if (name==="RelayURL" && normalizeRelayURL(value) && normalizeRelayURL(value)===normalizeRelayURL(previous[name]||"")) continue;
    for (const suffix of (name==="RelayURL"?["Key"]:["Key","Headers","Body"])) {
      const field = name.slice(0,-3) + suffix;
      if (previous[field] && !Object.hasOwn(change,field))
        throw new ApiError("更换服务地址时，请同时重新填写或清除原密钥、额外请求头和自定义请求体。");
    }
  }
}

export class ApiError extends Error {
	constructor(message, status = 400) {
		super(message);
		this.name = "ApiError";
		this.status = status;
	}
}

/**
 * 配置错误的说明里带着模块参数名，如「Grok 的密钥（GrokKey）没填」。在面板里这个括号没用，去掉。
 * 括号用 Unicode 转义写，保证打包后的脚本全是 ASCII。
 * @param {string} text 错误说明
 * @returns {string} 去掉括号里参数名的说明
 */
const plain = text => text.replace(/\uff08[A-Za-z]+\uff09/g, "");

/** 每个参数的默认值（来自模块参数表） */
const DEFAULTS = Object.fromEntries(ARGUMENTS.map(({ name, value }) => [name, value]));
/** 存密钥的那些参数：值不会出现在任何响应里 */
const SECRET_NAMES = new Set(Object.values(PROVIDERS).map(({ arg }) => `${arg}Key`));

/**
 * 给前端用的服务商清单。
 * @returns {{id:string,label:string,arg:string,model:string,relay:boolean,balance:boolean,image:{model:string}|null}[]} 服务商
 */
const describeProviders = () =>
	Object.entries(PROVIDERS).map(([id, { label, arg, model, image }]) => ({ id, label, arg, model, relay: id === "relay", balance: supportsBalance({ provider: id }), image: image ? { model: image.model } : null }));

/**
 * 把配置的结果整理成给前端看的一小段（不含密钥）。
 * @param {object} cfg resolveConfig 的结果
 * @param {object|null} image resolveImageConfig 的结果（对话配置不完整时 cfg 里没有它，所以单独传）
 * @returns {{ok:boolean,error?:string,label?:string,model?:string,image:null|{ok:boolean,label?:string,model?:string,error?:string}}} 概况
 */
function summarize(cfg, image) {
	return {
		ok: cfg.ok,
		...(cfg.ok ? {} : { error: plain(cfg.error) }),
		label: cfg.label,
		model: cfg.model,
		image: image === null ? null : image.ok ? { ok: true, label: image.label, model: image.model } : { ok: false, error: plain(image.error) },
	};
}

/**
 * 面板需要的全部信息：当前生效的设置（密钥只给遮蔽后的样子）、服务商清单、内置提示词、运行状态。
 * @returns {object} 一份 JSON
 */
export function buildView() {
	const saved = readSettings();
	const args = loadArgs(saved);
	const cfg = resolveConfig(args);
	const features = describeFeatures(args);
	const state = readState();
	const values = Object.fromEntries(fields.map(name=>[name,args[name]||""]));
	const secrets = {};
	for (const { name, value } of ARGUMENTS) {
		if (SECRET_NAMES.has(name)) {
			const key = (args[name] ?? "").replace(/^Bearer\s+/i, "");
			// 只给前端「有没有填」和遮住的样子；太短的密钥连遮住的样子也不给
			secrets[name] = key ? { hint: key.length > 12 ? maskKey(key) : "" } : null;
		} else {
			values[name] = args[name] ?? value;
		}
	}
	if (orphanKey(saved)) secrets.RelayKey={hint:"未绑定地址"};
	// 别名和大小写规范成面板里下拉选项的写法
	values.Provider = resolveProviderName(args.Provider || DEFAULT_PROVIDER) ?? values.Provider;
	values.ImageProvider = resolveProviderName(args.ImageProvider ?? "") ?? values.ImageProvider;
	const format = String(values.RelayFormat ?? "").toLowerCase();
	values.RelayFormat = format === "claude" ? "anthropic" : format || "openai";
	// 开关统一成 1 / 0（没填、填空都是打开）
	for (const item of features) values[item.arg] = item.enabled ? "1" : "0";
	// 自定义服务商：编号清单和每一份的设置；密钥和上面一样，只给「有没有填」和遮住的样子
	const customIds = parseIds(args.CustomIds);
	values.CustomIds = customIds.join(",");
	for (const id of customIds) {
		for (const field of CUSTOM_FIELDS) {
			const name = customName(id, field);
			if (field === "Key" || field === "Headers") {
				const key = (args[name] ?? "").replace(/^Bearer\s+/i, "");
				secrets[name] = key ? { hint: field==="Key" && key.length > 12 ? maskKey(key) : "" } : null;
			} else values[name] = args[name] ?? "";
		}
	}

	const balance = cfg.ok ? cachedBalance(cfg) : undefined;
	const test = cfg.ok && state.test?.scope === identity(cfg) ? state.test : null;
	const records = Array.isArray(state.history) ? state.history : [];
	const finished = records.filter(entry => entry.ok === true && typeof entry.ms === "number");
	const total = (state.ok ?? 0) + (state.fail ?? 0);
	const stats = {
		ok: state.ok ?? 0,
		fail: state.fail ?? 0,
		passed: state.passed ?? 0,
		total,
		rate: total ? Math.round(((state.ok ?? 0) / total) * 100) : null,
		average: finished.length ? `${(finished.reduce((sum, entry) => sum + entry.ms, 0) / finished.length / 1000).toFixed(1)} 秒` : "",
	};
	return {
		ok: true,
		version: VERSION,
		values,
		secrets,
		saved: Object.keys(saved),
		settingsVersion: settingsVersion(saved),
		recovery: recoveryStatus(),
		native: nativeReport(saved,args),
		providers: describeProviders(),
		builtin: { plain: defaultSystemPrompt(false), draw: defaultSystemPrompt(true), compose: DEFAULT_COMPOSE_PROMPT, vision: DEFAULT_VISION_PROMPT },
		limits: { timeout: TIMEOUT, custom: MAX_CUSTOM },
		defaults: { userAgent: USER_AGENT },
		formats: FORMATS,
		customFields: CUSTOM_FIELDS,
		templates: TEMPLATES,
		features,
		stats,
		history: records.map(describeEntry),
		week:args.KeepDays==="1"?week():[], cache:imageInfo()?.size||0, host:hostOf(cfg),
		profiles:Object.keys(Storage.getItem("profiles",{})),
		capabilities:{vision:cfg.vision,tools:!!cfg.image?.ok},
		config: summarize(cfg, resolveImageConfig(args)),
		status: {
			test: test ? describeTest(test) : "",
			testOk: test ? test.ok : null,
			balance: balance ?? null,
			balanceSupported: cfg.ok && supportsBalance(cfg),
			accountName: describeAccount(cfg, balance),
			accountRequest: state.account ?? null,
		},
	};
}

/**
 * 把面板里还没保存的修改盖在当前设置上，得到「现在保存会是什么样」的参数。
 * @param {unknown} values 草稿：名称 → 用户填的文字
 * @returns {Record<string, string>} 参数
 * @throws {ApiError} 草稿里有不合规矩的值时
 */
function draftArgs(values) {
	const { values: clean, errors } = normalizeValues(values ?? {});
	if (errors.length > 0) throw new ApiError(errors.map(item => item.error).join("\n"));
	checkDestination(clean);
	return { ...loadArgs(), ...clean };
}

/**
 * 列模型之前，给「必填但还没填的模型名」补一个占位。自建中转没有默认模型名，
 * 不补的话，用户想先看看有哪些模型再选，却被「模型名称没填」挡住了。
 * @param {Record<string, string>} args 参数
 * @returns {Record<string, string>} 补了占位的参数
 */
function withPlaceholderModels(args) {
	const patch = {};
	const chat = resolveProviderName(args.Provider || DEFAULT_PROVIDER);
	const customId = chat && parseProviderId(chat);
	if (customId) {
		if (!args[customName(customId, "Model")]) patch[customName(customId, "Model")] = "-";
	} else if (chat && !PROVIDERS[chat].model && !args[`${PROVIDERS[chat].arg}Model`]) patch[`${PROVIDERS[chat].arg}Model`] = "-";
	const image = resolveProviderName(args.ImageProvider ?? "");
	const imageDefault = image && !parseProviderId(image) ? PROVIDERS[image].image?.model : "";
	if (image && !imageDefault && !args.ImageModel) patch.ImageModel = "-";
	return { ...args, ...patch };
}

/**
 * 保存设置。
 * @param {{set?:Record<string,string>,remove?:string[]}} body set 是改过的项；remove 是要删掉的项（删掉后这一项重新用模块参数）
 * @returns {object} 保存后的面板信息
 * @throws {ApiError} 有不合规矩的值时（一项都不保存）
 */
function save({ set = {}, remove = [] }) {
	const { values, errors } = normalizeValues(set);
	if (errors.length > 0) throw new ApiError(errors.map(item => item.error).join("\n"));
	if (!Array.isArray(remove) || remove.some(name => !isSettingName(name))) throw new ApiError("要恢复的设置项不对。");
	const saved=readSettings(),current=loadArgs(saved),base=Anywhere.params.all();
	if (remove.some(name=>Object.hasOwn(values,name))) throw new ApiError("同一字段不能同时修改和恢复。");
	if (Object.hasOwn(values,"RelayKey") && values.RelayKey && remove.includes("RelayURL"))
		throw new ApiError("不能在移除地址的同时更换中转密钥。");
	if (Object.hasOwn(values,"RelayKey") && values.RelayKey && !Object.hasOwn(values,"RelayURL")) {
		values.RelayURL=normalizeRelayURL(current.RelayURL || "");
		if (!values.RelayURL) throw new ApiError("请同时确认中转地址并重新填写密钥。");
	}
	if (remove.includes("RelayURL") && saved.RelayKey && !remove.includes("RelayKey"))
		throw new ApiError("请将中转地址和密钥一同恢复。");
	if (orphanKey(saved) && Object.hasOwn(values,"RelayURL") && !Object.hasOwn(values,"RelayKey"))
		throw new ApiError("旧中转密钥未绑定地址。请确认地址并重新填写密钥。");
	const changes={...values};
	for(const name of remove) changes[name]=base[name]||"";
	checkDestination(changes);
	for(const name of remove){
	  if(name==="RelayKey"&&changes[name]){const url=name.slice(0,-3)+"URL";if((changes[url]??current[url])!==base[url])throw new ApiError("请先恢复原地址，避免密钥发给其他服务。");}
	}
	const next={...current,...changes};
	if(next.AutoBackup==="1" && (!next.BackupRoute||!configured(next,"Backup").ok)) throw new ApiError("请先选定并配置备用服务");
	for(const task of Object.keys(tasks)) if(next[task+"Route"]?.startsWith("custom:")&&!parseIds(next.CustomIds).includes(next[task+"Route"].slice(7))) throw new ApiError("请重新选择"+tasks[task]+"服务");
	if(Object.hasOwn(values,"RelayURL")&&values.RelayURL!==base.RelayURL&&!Object.hasOwn(values,"RelayKey")&&!current.RelayKey)values.RelayKey="";
	saveSettings({ set: values, remove });
	if (Object.keys(changes).some(k => /^(EnableAccount|AccountText|Provider)$|(?:Key|Model|URL|Name)$/.test(k))) clearAccountStatus();
	if(next.KeepDays!=="1")Storage.removeItem("days");
	if(Object.keys(values).some(k=>/URL$|Key$|Model$|Provider$|Route$|Headers$|Format$/.test(k))||remove.length)clearChat();
	return buildView();
}

/**
 * 用草稿里的设置问模型一句话，并记下结果（Surge 里的面板也会显示）。
 * @param {{values?:object,prompt?:string}} body values 是草稿；prompt 是要问的话，不填就问 pong
 * @returns {Promise<object>} { ok, label, model, ms, reply | error }
 */
async function test({ values, prompt }) {
	const cfg = resolveConfig(draftArgs(values));
	if (!cfg.ok) return { ok: false, error: plain(cfg.error) };
	const text = typeof prompt === "string" ? prompt.trim().slice(0, 2000) : "";
	const { reply, ...result } = await testModel(cfg, { ...(text && { text }), timeout: Math.min(cfg.timeout, WAIT.test) });
	if (!Object.keys(values||{}).length) recordTest({...result,scope:identity(cfg)});
	return { ok: result.ok, label: cfg.label, model: cfg.model, ms: result.ms, ...(result.ok ? { reply } : { error: result.error }) };
}

/**
 * 向服务商要模型列表，让面板里可以直接选。
 * @param {{values?:object,target?:"chat"|"image"}} body values 是草稿；target 是给对话还是给绘图选
 * @returns {Promise<object>} { ok, models, hidden } 或 { ok: false, error }。选对话模型时，名字看起来不是对话的（嵌入、语音、画图……）放在 hidden 里，其余在 models 里；选绘图模型时全在 models 里
 */
async function models({ values, target }) {
	const args = withPlaceholderModels(draftArgs(values));
	let source;
	if (target === "image") {
		const image = resolveImageConfig(args);
		if (!image) return { ok: false, error: "还没有选绘图的服务商。" };
		if (!image.ok) return { ok: false, error: plain(image.error) };
		// 画图接口是 OpenAI 风格的，列模型也用 OpenAI 的写法
		source = { ...image, format: "openai", ...(args.Policy && { policy: args.Policy }) };
	} else {
		source = resolveConfig(args);
		if (!source.ok) return { ok: false, error: plain(source.error) };
	}
	try {
		const all = await listModels(source, { timeout: WAIT.models });
		return target === "image" ? { ok: true, models: all, hidden: [] } : { ok: true, models: all.filter(isChatModel), hidden: all.filter(id => !isChatModel(id)) };
	} catch (error) {
		return { ok: false, error: failureText(error) };
	}
}

/**
 * 用草稿里的设置画一张图（测试绘图）。
 * @param {{values?:object,prompt?:string}} body values 是草稿；prompt 是画图的描述，不填就画一只小企鹅
 * @returns {Promise<object>} { ok, label, model, ms, mime, width, height, size, b64 | error }
 */
async function draw({ values, prompt }) {
	const args = draftArgs(values);
	const image = resolveImageConfig(args);
	if (!image) return { ok: false, error: "还没有选绘图的服务商。" };
	if (!image.ok) return { ok: false, error: plain(image.error) };
	const text = (typeof prompt === "string" ? prompt.trim().slice(0, 2000) : "") || DRAW_PROMPT;
	const started = Date.now();
	const base = { label: image.label, model: image.model };
	try {
		const bytes = await generateImage(image, text, { timeout: WAIT.draw, ...(args.Policy && { policy: args.Policy }) });
		// 和 Siri 里画图走同样的检查，面板上能看到的才是真正能用的
		const info = inspectImage(bytes);
		return { ok: true, ...base, ms: Date.now() - started, mime: info.mime, width: info.width, height: info.height, size: bytes.length, b64: bytesToBase64(bytes) };
	} catch (error) {
		return { ok: false, ...base, ms: Date.now() - started, error: failureText(error) };
	}
}

/**
 * 重新查一次余额（忽略缓存）。
 * @returns {Promise<{ok:true,balance:string|null,accountName?:string}>} balance 为 null 表示这家查不了或没查到
 */
async function balance() {
	const cfg = resolveConfig(loadArgs());
	if (!cfg.ok || !supportsBalance(cfg)) return { ok: true, balance: null };
	const text = await getBalance(cfg, { force: true, timeout: WAIT.balance });
	return { ok: true, balance: text ?? null, accountName: describeAccount(cfg, text) };
}

// Portable snapshots contain no API keys, custom headers, raw body overrides
// or arbitrary URL paths. Importing presents a draft before any change is applied.
function portable(values) {
  const entries=Object.entries(values).filter(([k,v])=>{
    if(!isSettingName(k)||/(Key|Headers|Body|UserAgent)$/.test(k))return false;
    if(/URL$/.test(k))return !v || /^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/v\d+(?:beta)?)?\/?$/i.test(v);
    return !["Policy","LogLevel","AutoBackup","RetryTimeout","VoiceRoute","KeepDays","ImageHost"].includes(k);
  });
  return Object.fromEntries(entries);
}
function exportSettings(){
  return {version:1,values:portable(buildView().values)};
}
function importSettings(data) {
  if(data?.version!==1 || !data.values || Array.isArray(data.values)||typeof data.values!=="object") throw new ApiError("请选择本面板导出的 JSON 文件");
  const {values,errors}=normalizeValues(portable(data.values));
  if(errors.length)throw new ApiError(errors[0].error);
  // Do not drop existing custom services when merging a profile.
  const ids=new Set([...parseIds(loadArgs().CustomIds),...parseIds(values.CustomIds)]);
  if(ids.size>MAX_CUSTOM)throw new ApiError("自定义服务商过多");
  values.CustomIds=Array.from(ids).join(",");
  return {ok:true,values};
}
function profile({op,name}){
  if(typeof name!=="string"||!name.trim()||name.length>32||Object.hasOwn(Object.prototype,name)||name==="prototype") throw new ApiError("请填写有效的方案名");
  const all=Storage.getItem("profiles",{});
  if(op==="load")return importSettings(all[name]);
  if(op==="save"){
    if(!Object.hasOwn(all,name)&&Object.keys(all).length>=6)throw new ApiError("最多保存 6 套方案");
    all[name]=exportSettings();
  }else if(op==="delete")delete all[name];
  else throw new ApiError("无法识别方案操作");
  if(Object.keys(all).length)Storage.setItem("profiles",all);
  else Storage.removeItem("profiles");
  return buildView();
}
function clearData({target}){
  if(target==="chats")clearChat();
  else if(target==="image")clearImages();
  else if(target==="settings"){
    clearSettings();clearChat();clearImages();resetStats();Storage.removeItem("profiles");Storage.removeItem("SiriLLM");
  }else throw new ApiError("未知数据类型");
  return buildView();
}

function recover({box,apply}) {
	const {values,time} = openSettings(box);
	const routes = Object.entries(values).filter(([name,value]) => name.endsWith("URL") && value)
		.map(([,url]) => hostOf({baseURL:url}) || "未识别地址");
	if (apply !== true) {
		const cfg = resolveConfig(loadArgs(values));
		const active = readSettings();
		const same = Object.keys(active).length > 0 && sameSettings(values,active);
		return {ok:true,count:Object.keys(values).length,time,routes,same,
			provider:cfg.label||"未配置",model:cfg.model||"未配置",host:hostOf(cfg)};
	}
	// Replace the web layer as a unit. Do not combine two providers' credentials.
	const remove = Object.keys(readSettings()).filter(k => !Object.hasOwn(values,k));
	saveSettings({set:values,remove});
	clearChat();
	clearAccountStatus();
	if (values.KeepDays !== "1") Storage.removeItem("days");
	return buildView();
}

function preferNative() {
	const saved=readSettings();
	const {take}=nativeReport(saved,loadArgs(saved));
	if (!take.length) throw new ApiError("原生配置尚未对齐，未改动网页设置。");
	saveSettings({remove:take});
	clearChat(); clearAccountStatus();
	return buildView();
}

const ACTIONS = {
	preferNative,
	backup: () => ({ok:true,box:sealSettings(readSettings())}),
	recover,
	clear:clearData, profile, export:()=>({ok:true,data:exportSettings()}), import:({data})=>importSettings(data),
	state: () => buildView(),
	save,
	test,
	models,
	draw,
	balance,
	/** 清掉面板里保存的设置，改回用模块参数（自定义服务商没有模块参数可退，保留） */
	reset: () => {
		clearSettings({ keepCustom: true });clearAccountStatus();clearChat();Storage.removeItem("days");
		return buildView();
	},
	/** 清除累计次数、最近一次请求和测试结果 */
	"clear-stats": () => {
		resetStats();
		return buildView();
	},
};

/** 面板能调用的全部操作名 */
export const ACTION_NAMES = Object.freeze(Object.keys(ACTIONS));

/**
 * 处理一次面板接口请求。
 * @param {string} action 操作名，如 save
 * @param {string|undefined} rawBody 请求体（JSON 文本）
 * @returns {Promise<object>} 响应内容（JSON）
 * @throws {ApiError} 操作不存在、请求体不是 JSON、值不合规矩时
 */
export async function handleApi(action, rawBody) {
	const handler = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined;
	if (!handler) throw new ApiError("没有这个操作。", 404);
	let body = {};
	if (rawBody) {
		try {
			body = JSON.parse(rawBody);
		} catch {
			throw new ApiError("提交的内容不是 JSON。");
		}
		if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError("提交的内容格式不对。");
	}
	if (action !== "state") {
		if (body.expected !== settingsVersion(readSettings()))
			throw new ApiError("配置或存储状态已经变化，已停止操作。请保留旧页面并检查原订阅。");
	}
	return handler(body);
}
