import { secondsLeft } from "./budget.mjs";
import { BLANK_REFINEMENTS, composeSystem, splitCompose } from "./compose.mjs";
import { configured,route,identity,hostOf,rememberRoute } from "./routing.mjs";
import { FEATURE_NAMES, identifyFeature, isEnabled } from "./features.mjs";
import { headerOf } from "./headers.mjs";
import { IMAGE_TOOL, generateImage, publishImage } from "./image.mjs";
import { callModel, imageRejected, toolsRejected } from "./llm.mjs";
import { complete, log } from "./log.mjs";

import { FIX_HINT, PARAMS } from "./platform.mjs";
import { recallConversation, rememberConversation } from "./session.mjs";
import { conversationArgs } from "./settings.mjs";
import { IMAGE_GONE, SIRI_VISION_MODEL_ID, buildComposeBody, buildSiriBody, buildSiriImageBody, deriveSummary, detectRequest, newSessionId, parseSiriRequest, sessionIdOf, stripImages, userText } from "./siri.mjs";
import { recordPass, recordRequest } from "./state.mjs";
import { noVisionText, visionSummary } from "./vision.mjs";

const SSE_HEADERS = { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" };
/** 配置有问题、拿不到服务商网址时，continue_url 用千问官网 */
const FALLBACK_SITE = "https://m.qianwen.com/";
/** 总共允许的时间用掉大半之后，剩下不足这么多秒就不再发起新的请求（画图、重试），直接说明原因 */
const MIN_SECONDS = 5;

const reasonOf = error => error?.message ?? String(error);
/** 把几行字拼成一段，空的行去掉 */
const lines = (...parts) => parts.filter(Boolean).join("\n");
/** 请求失败时显示给用户的回答（显示在 Siri 的回答里，或写作工具的正文里）。hint 是原因后面补充的一行建议 */
const failure = (cfg, reason, hint = "") => ({ ok: false, kind: "text", text: lines("请求失败", `服务商：${cfg.label} · ${cfg.model}`, `原因：${reason}`, hint), error: reason });
/** 服务商说图片有问题时，提醒用户这个模型可能不能识图 */
const imageHint = error => (imageRejected(error) ? "提示：这个模型可能不能识图，请换一个能识图的模型。" : "");
/** 日志里怎么称呼这一类请求 */



/**
 * 读出请求里的消息，并判断是 Siri 对话还是写作工具里的「撰写」（见 detectRequest）。
 * @param {string|object|undefined} raw `$request.body`
 * @param {Record<string, string>|undefined} headers `$request.headers`（里面的 User-Agent 用来认是哪一类功能，见 features.mjs）
 * @returns {{messages:{role:string,parts:object[]}[],mode:"chat"|"compose",contentKey:string,feature:"chat"|"compose"|"vision"}|null} 消息和请求种类；不是预期的格式时返回 null
 */
function readRequest(raw, headers) {
	try {
		const body = typeof raw === "string" ? JSON.parse(raw) : raw;

		const format = { ...detectRequest(body), feature: identifyFeature(headerOf(headers, "user-agent"), body) };
		// 只有 Siri 的话是语音转写出来的，才需要去掉「问千问」这类唤起说法；写作工具里是打字输入的要求，视觉智能是照片
		const messages = parseSiriRequest(body, { clean: format.feature === "chat" });
		return messages.length ? { messages, ...format } : null;
	} catch {
		return null;
	}
}

/**
 * 请求模型。模型或中转不支持工具调用时，去掉工具再试一次（这时只能聊天，不能画图）。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {object[]} input 内部消息
 * @param {object[]|undefined} tools 可以让模型调用的工具
 * @param {() => number} left 还剩多少秒
 * @returns {Promise<{text:string,toolCalls:object[]}>} 模型的回答
 */
async function askModel(cfg, input, tools, left) {
	try {
		return await callModel(cfg, input, { tools, timeout: left() });
	} catch (error) {
		if (!tools || !toolsRejected(error) || left() < MIN_SECONDS) throw error;
		log.warn("模型或中转不支持工具调用，改用普通对话（这样不能画图）");
		return callModel(cfg, input, { timeout: left() });
	}
}

/**
 * 模型决定要画图后：请求画图接口，把图片存到本地，拿到给 Siri 的图片地址。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {object[]} messages 内部消息（取不到画图描述时用用户说的话）
 * @param {{arguments:{prompt?:string,caption?:string}}} call 模型的工具调用
 * @param {string} replyText 模型同时说的话（可能为空）
 * @param {() => number} left 还剩多少秒
 * @returns {Promise<object>} 本次结果
 */
async function drawImage(cfg, messages, call, replyText, left) {
	const prompt = String(call.arguments?.prompt ?? "").trim() || userText(messages);
	const caption = String(call.arguments?.caption ?? "").trim() || replyText.trim() || prompt;
	const fail = reason => ({ ok: false, kind: "image", text: lines("画图失败", `绘图：${cfg.image.label} · ${cfg.image.model}`, `原因：${reason}`), error: reason });
	if (!prompt) return fail("模型没有给出画图的描述。");
	if (left() < MIN_SECONDS) return fail(`等待时间不够了，请在${PARAMS}里把 Timeout 调大一些。`);
	try {
		const bytes = await generateImage(cfg.image, prompt, { timeout: left(), policy: cfg.policy });
		return { ok: true, kind: "image", text: caption, image: { ...publishImage(bytes), prompt } };
	} catch (error) {
		return fail(reasonOf(error));
	}
}

/**
 * 处理写作工具里的「撰写」：只请求模型写文字（不画图），回答按约定的格式拆成正文和三条修改建议。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {object[]} messages 内部消息
 * @param {number} started 开始时间（毫秒），用来算还剩多少时间
 * @returns {Promise<{ok:boolean,kind:"text",text:string,refinements:string[],error?:string}>} 本次结果；失败时 text 是给用户看的说明
 */
async function compose(cfg, messages, started) {
	const input = cfg.vision ? messages : stripImages(messages);
	try {
		const reply = await callModel(cfg, input, { system: composeSystem(cfg.composePrompt), timeout: secondsLeft(started, cfg.timeout) });
		const { body, refinements } = splitCompose(reply.text);
		return body ? { ok: true, kind: "text", text: body, refinements } : { ...failure(cfg, "模型没有返回内容。"), refinements: BLANK_REFINEMENTS };
	} catch (error) {
		return { ...failure(cfg, reasonOf(error)), refinements: BLANK_REFINEMENTS };
	}
}

/**
 * 处理视觉智能（相机识图）：用户消息里只有一张照片。模型不能识图时直接说明、不去问模型；能识图就用视觉智能提示词，不带任何工具。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {object[]} messages 内部消息
 * @param {number} started 开始时间（毫秒），用来算还剩多少时间
 * @returns {Promise<{ok:boolean,kind:"text",text:string,error?:string}>} 本次结果；失败时 text 是给用户看的说明
 */
async function see(cfg, messages, started) {
	if (!cfg.vision) return { ok: false, kind: "text", text: noVisionText(cfg), error: "当前模型不支持识图" };
	try {
		const reply = await callModel(cfg, messages, { system: cfg.visionPrompt, timeout: secondsLeft(started, cfg.timeout) });
		const text = reply.text.trim();
		return text ? { ok: true, kind: "text", text } : failure(cfg, "模型没有返回内容。");
	} catch (error) {
		return failure(cfg, reasonOf(error), imageHint(error));
	}
}

/**
 * 处理一次问话：先问模型，如果模型要画图再去画。
 * @param {object} cfg resolveConfig 的成功结果
 * @param {object[]} messages 内部消息
 * @param {number} started 开始时间（毫秒），用来算还剩多少时间
 * @returns {Promise<{ok:boolean,kind:"text"|"image",text:string,error?:string,image?:object}>} 本次结果；失败时 text 是给用户看的说明
 */
async function converse(cfg, messages, started) {
	const left = () => secondsLeft(started, cfg.timeout);
	const input = cfg.vision ? messages : stripImages(messages);
	const fail = reason => failure(cfg, reason);

	let reply;
	try {
		reply = await askModel(cfg, input, cfg.image?.ok ? [IMAGE_TOOL] : undefined, left);
	} catch (error) {
		return failure(cfg, reasonOf(error), imageHint(error));
	}
	const call = reply.toolCalls.find(item => item.name === IMAGE_TOOL.name);
	if (call && cfg.image?.ok) return drawImage(cfg, messages, call, reply.text, left);
	const text = reply.text.trim();
	return text ? { ok: true, kind: "text", text } : fail("模型没有返回内容。");
}

/**
 * 按请求种类把结果包成响应体：写作工具要 {body, refinements}，Siri 要文字或图片回答。
 * @param {{mode:"chat"|"compose",feature:string,contentKey:string,outcome:object,messages:object[],continueUrl:string,session:{id:string,resumed:boolean}}} options mode 是请求种类；contentKey 是请求要求的放正文的键；outcome 是本次结果；messages 用来取标题；session 是这条响应所属的会话
 * @returns {string} 完整的 SSE 文本
 */
function buildBody({ mode, feature, contentKey, outcome, messages, continueUrl, session }) {
	if (mode === "compose") return buildComposeBody({ text: outcome.text, refinements: outcome.refinements ?? BLANK_REFINEMENTS, contentKey, continueUrl, session });
	if (feature === "vision") return buildSiriBody({ text: outcome.text, continueUrl, summary: visionSummary(outcome.text), model: SIRI_VISION_MODEL_ID, session });
	const summary = deriveSummary(messages);
	return outcome.ok && outcome.kind === "image" ? buildSiriImageBody({ ...outcome.image, caption: outcome.text, summary, continueUrl, session }) : buildSiriBody({ text: outcome.text, continueUrl, summary, session });
}

export async function run(input) {
	let finished = false;
	const finish = payload => {
		if (finished) return;
		finished = true;
		complete(payload);
	};
	try {
		const args = conversationArgs();

		const request = readRequest(input?.body, input?.headers);
		if (!request) {
			log.warn("请求体不是预期的 Siri 格式，已原样放行");

			return finish({});
		}

		const { mode, contentKey, feature } = request;
		if (args.storageFallback && (feature!=="chat" || mode!=="chat" || request.messages.some(m=>m.parts.some(p=>p.type!=="text")))) return finish({response:{status:503,headers:{},body:"Siri-LLM settings unavailable"}});
		if (!isEnabled(args, feature)) {
			log.info(`${FEATURE_NAMES[feature]}已在设置里关闭，原样放行`);
			recordPass(feature);
			return finish({});
		}
		const started = Date.now();
		const id = sessionIdOf(input.url);
		const session = {id:id||newSessionId(),resumed:Boolean(id)};
		// Never trust client-supplied previous turns across a provider change.
		const current = request.messages.findLast(m=>m.role==="user");
		if(!current) return finish({});
		const pick=route(args,feature,current,id);
		let cfg=configured(args,pick.task,pick.provider==="default"?"":pick.provider);
		let scope=identity(cfg,args.storageFallback?"native-fallback":feature);
		const cacheKey=session.id+":"+scope;
		const previous=id?recallConversation(cacheKey):[];
		let messages=[...previous,current];
		let outcome,backup=false,primaryCode;
		if(!cfg.ok) {
			outcome={ok:false,kind:"text",text:lines("还没配置好",cfg.error,FIX_HINT),error:"config"};
		} else if(pick.command) {
			rememberRoute(session.id,pick.provider);
			outcome={ok:true,kind:"control",text:"本段对话已切换到 "+cfg.label+" · "+cfg.model+"。请继续提问。"};
		} else {
			const canRetry=feature==="chat" && mode==="chat" && !pick.provider && args.AutoBackup==="1" &&
				args.BackupRoute && !cfg.image && current.parts.every(p=>p.type==="text");
			const total=cfg.timeout;
			if(canRetry && args.RetryTimeout==="1") cfg.timeout=Math.max(5,Math.floor(total*0.6));
			outcome=await (mode==="compose"?compose:feature==="vision"?see:converse)(cfg,messages,started);
			const code=cfg.networkCode;
			const transient=[429,500,502,503,504].includes(code) || (args.RetryTimeout==="1" && ["timeout",408].includes(code));
			if(canRetry && !outcome.ok && transient && secondsLeft(started,total)>=MIN_SECONDS) {
				const other=configured(args,"Backup");
				if(other.ok && identity(other,feature)!==scope) {
					backup=true;
					primaryCode=code;
					cfg={...other,image:null,timeout:total};
					scope=identity(cfg,feature);
					messages=[current];
					outcome=await converse(cfg,messages,started);
				}
			}
		}
		if(outcome.kind!=="control"){
			if(args.PriceIn && args.PriceOut)args.priceScope=identity(configured(args),feature);
			recordRequest({ok:outcome.ok,kind:outcome.kind,feature,provider:cfg.provider,label:cfg.label,model:cfg.model,
				host:hostOf(cfg),scope,ms:Date.now()-started,chars:outcome.text.length,backup,primaryCode,usage:cfg.usage,
				code:outcome.ok?null:cfg.networkCode||(!cfg.ok?"config":outcome.kind==="image"?"image":"reply")},args);
		}
		if(outcome.ok && outcome.kind!=="control"){
			if(pick.provider)rememberRoute(session.id,pick.provider);
			rememberConversation(session.id+":"+scope,[...stripImages(messages,IMAGE_GONE),{role:"assistant",parts:[{type:"text",text:outcome.text}]}]);
		}
		const continueUrl = cfg.site || FALLBACK_SITE;
		const body = buildBody({ mode, feature, contentKey, outcome, messages, continueUrl, session });
		finish({ response: { status: 200, headers: SSE_HEADERS, body } });
	} catch (error) {
		log.error(reasonOf(error));
		if (!finished) finish({response:{status:502, headers:{}, body:"Siri-LLM processing error"}});
	}
}
