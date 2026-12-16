const SEPARATOR = " · ";
const stamp = ts => new Date(ts).toLocaleString();
const seconds = ms => `${(ms / 1000).toFixed(1)} 秒`;
const outcomeLine = (item, extras) => [item.ok ? "成功" : "失败", stamp(item.t), seconds(item.ms), ...(item.ok ? extras : [item.error ?? "未知原因"])].join(SEPARATOR);
export const describeTest = test => outcomeLine(test, []);
export const describeEntry = entry => ({
	when: stamp(entry.t), host:entry.host||"",backup:!!entry.backup,primaryCode:entry.primaryCode,tokens:entry.usage?entry.usage.input+entry.usage.output:null, ms:entry.ms,
	feature: entry.feature ?? "chat",
	pass: entry.pass === true,
	ok: entry.ok === true,
	kind: entry.kind ?? "text",
	seconds: typeof entry.ms === "number" ? seconds(entry.ms) : "",
	chars: entry.chars ?? 0,
	label: entry.label ?? "",
	model: entry.model ?? "",
	error: entry.error ?? "",
});
