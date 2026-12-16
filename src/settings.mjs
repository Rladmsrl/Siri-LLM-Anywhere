import {resolveConfig} from "./config.mjs";
import {nativeArgs, effectiveArgs, normalizeFlags} from "./native.mjs";
import { parseCustomName, parseIds } from "./custom.mjs";
import { Storage } from "./deps.mjs";

/**
 * 设置面板里保存的设置。键名和模块参数同名，值都是文字。
 * 面板里保存过的项优先于模块参数；没保存过的项仍然用模块参数。
 * 不同脚本之间要共享数据，必须用同一个显式键名（Surge 的限制），和 src/state.mjs 一样。
 */
const KEY = "SiriLLMSettings";

export class SettingsError extends Error {}
const unreadable = () => new SettingsError("网页配置读取异常，已停止写入。请勿重置或重新导入，先检查原模块和隧道，再重试。");

// A failed disk read must never become a valid empty configuration.
export function readSettings() {
	let raw, failed = false;
	try {
		raw = Anywhere.store.getString(KEY, true);
	} catch { failed = true; }
	if (raw == null) {
		try {
			const bytes = Anywhere.store.get(KEY, true);
			if (bytes == null) {
				if (failed || Anywhere.store.keys(true).includes(KEY)) throw unreadable();
				return {};
			}
			raw = Anywhere.codec.utf8.decode(bytes);
		} catch { throw unreadable(); }
	}
	try {
		const saved = JSON.parse(raw);
		if (!saved || typeof saved !== "object" || Array.isArray(saved) ||
			Object.values(saved).some(v => typeof v !== "string")) throw unreadable();
		return saved;
	} catch { throw unreadable(); }
}

// The UI sees a random version only. Keep the comparison digest in tunnel memory.
export function settingsVersion(saved) {
	const native = Object.entries(Anywhere.params.all?.() || {}).sort(([a],[b])=>a<b?-1:a>b?1:0);
	const fingerprint = Anywhere.codec.hex.encode(Anywhere.crypto.sha256(
		Anywhere.codec.utf8.encode(JSON.stringify([saved,native]))));
	const previous = Storage.getItem("settingsGuard");
	if (previous?.fingerprint === fingerprint) return previous.id;
	const id = Anywhere.codec.hex.encode(Anywhere.crypto.randomBytes(16));
	Storage.setItem("settingsGuard", {id, fingerprint});
	return id;
}

function commitSettings(next) {
	if (Object.keys(next).length) Storage.setItem(KEY,next);
	else Storage.removeItem(KEY);
	if (JSON.stringify(readSettings()) !== JSON.stringify(next))
		throw new SettingsError("写入后校验失败，请保留备份并检查存储空间。");
	return next;
}

/**
 * 当前生效的参数：模块参数，再用面板里保存的设置盖在上面。所有脚本都从这里取配置。
 * @returns {Record<string, string>} 交给 resolveConfig 的参数
 */
export function loadArgs(saved) {
  const base = nativeArgs();
  return effectiveArgs(base,base.EnablePanel==="0" ? {} : (saved ?? readSettings()));
}

// No implicit retries to a different model on a provider error. This explicit
// opt-in is exclusively for unavailable local storage and text chat.
export function conversationArgs() {
  try { return loadArgs(); }
  catch (error) {
    if (!(error instanceof SettingsError)) throw error;
    const base = normalizeFlags(nativeArgs());
    if (base.FallbackOnError!=="1" || base.EnableChat!=="1" || !resolveConfig(base).ok) throw error;
    return {...base, ImageProvider:"", storageFallback:true};
  }
}

/**
 * 保存设置（调用前要先用 normalizeValues 校验）。
 * @param {{set?:Record<string,string>,remove?:string[]}} change set 里的项写入；remove 里的项删掉，删掉之后这一项重新用模块参数
 * @returns {Record<string, string>} 保存后的全部设置
 */
export function saveSettings({ set = {}, remove = [] } = {}) {
	const next = { ...readSettings(), ...set };
	for (const name of remove) delete next[name];
	pruneCustom(next);
	return commitSettings(next);
}

/**
 * 清掉不属于任何自定义服务商的残留：编号清单 CustomIds 里已经没有的那些，它们的设置项也一起删掉（删除服务商就是改编号清单）。
 * 编号清单空了就整项删掉。
 * @param {Record<string, string>} settings 要整理的设置（直接修改）
 */
function pruneCustom(settings) {
	const ids = new Set(parseIds(settings.CustomIds));
	if (ids.size === 0) delete settings.CustomIds;
	for (const name of Object.keys(settings)) {
		const parsed = parseCustomName(name);
		if (parsed && !ids.has(parsed.id)) delete settings[name];
	}
}

/**
 * 清掉面板里保存的设置，之后用模块参数。
 * @param {{keepCustom?:boolean}} [options] keepCustom 为 true 时保留自定义服务商（它们不是对模块参数的改动，没有模块参数可以退回，删掉就丢了）
 */
export function clearSettings({ keepCustom = false } = {}) {
	const kept = keepCustom ? Object.entries(readSettings()).filter(([name]) => name === "CustomIds" || parseCustomName(name)) : [];
	commitSettings(Object.fromEntries(kept));
}
