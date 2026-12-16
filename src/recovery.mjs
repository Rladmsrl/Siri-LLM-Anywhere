// The recovery key is a native parameter. Neither the key nor the decrypted
// settings are returned by the backup API. Only web overrides are archived.
import {SettingsError} from "./settings.mjs";
import {normalizeValues} from "./settings-rules.mjs";

const FORMAT = "Siri-LLM-Anywhere/settings/1";
const rawKey = () => String(Anywhere.params.get("RecoveryKey") || "").trim();
function keyBytes() {
	const raw = rawKey();
	if (!/^[a-f0-9]{64}$/i.test(raw)) throw new SettingsError("请在原生参数 RecoveryKey 填写独立的 64 位随机恢复码。");
	return Anywhere.codec.hex.decode(raw);
}

export function recoveryStatus() {
	if (!rawKey()) return {mode:"off"};
	try {
		const id = Anywhere.codec.hex.encode(Anywhere.crypto.sha256(keyBytes())).slice(0,24);
		return {mode:"on",id};
	} catch { return {mode:"invalid"}; }
}

function archiveValues(saved) {
	if (!Object.keys(saved).length) throw new SettingsError("没有网页设置，已保留原备份。");
	const values = {...saved};
	// Preserve absent overrides. effectiveArgs only inherits a native key when
	// the normalized addresses match. Keep an unbound legacy key quarantined.
	if (values.RelayKey && !Object.hasOwn(values,"RelayURL")) values.RelayURL = "";
	return values;
}

// Compare only authenticated plaintext inside the tunnel. No digest of a key is exported.
export function sameSettings(values, saved) {
	const source = archiveValues(saved);
	return Object.keys(source).length===Object.keys(values).length &&
		Object.keys(source).every(k=>Object.hasOwn(values,k) && source[k]===values[k]);
}

export function sealSettings(saved) {
	const values = archiveValues(saved);
	const {utf8,base64} = Anywhere.codec;
	const box = Anywhere.crypto.aesGCM.encrypt({
		key:keyBytes(), aad:utf8.encode(FORMAT),
		plaintext:utf8.encode(JSON.stringify({values,time:Date.now()}))
	});
	return {format:FORMAT,iv:base64.encode(box.nonce),data:base64.encode(box.ciphertext),tag:base64.encode(box.tag)};
}

export function openSettings(box) {
	const key = keyBytes();
	const {utf8,base64} = Anywhere.codec;
	try {
		if (box?.format !== FORMAT || typeof box.data !== "string" || box.data.length > 1500000 ||
			typeof box.iv !== "string" || box.iv.length !== 16 || typeof box.tag !== "string" || box.tag.length !== 24) throw Error();
		const bytes = Anywhere.crypto.aesGCM.decrypt({key, aad:utf8.encode(FORMAT),
			nonce:base64.decode(box.iv),ciphertext:base64.decode(box.data),tag:base64.decode(box.tag)});
		const decoded = JSON.parse(utf8.decode(bytes));
		const {values,errors} = normalizeValues(decoded.values);
		if (errors.length || !Object.keys(values).length || !Number.isSafeInteger(decoded.time)) throw Error();
		if (values.RelayKey && !Object.hasOwn(values,"RelayURL")) throw Error();
		return {values,time:decoded.time};
	} catch {
		throw new SettingsError("无法验证备份。请检查文件和原恢复码，当前配置未改动。");
	}
}
