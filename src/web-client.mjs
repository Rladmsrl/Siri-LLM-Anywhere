/**
 * 设置面板的网页端程序。它在手机的浏览器里运行，不在 Surge 里运行。
 *
 * 页面把这个函数的源码（toString）原样放进 <script>，所以它必须自给自足：
 * 不能引用本文件以外的任何变量、函数或模块，源码里也不能出现 </script 和 <!--。
 * 界面一律用 textContent / 文本节点生成（见 h），不用 innerHTML：
 * 服务商返回的模型名、错误说明、模型的回答都是外面来的文字，不能当成网页代码。
 *
 * 界面是一个「应用壳」：手机上底部是标签栏，宽屏上左边是侧栏；五个页面——概览、模型、提示词、接管、设置。
 * 只画当前这个页面的卡片；换页面不会丢失已经填的内容（它们都在 draft 里）。
 * 数据流：打开页面 → api("state") 取回当前设置 → 用户的修改先存进 draft（草稿）→
 * 「测试」「选择模型」把草稿一起交给 Surge 试用 → 点「保存」才真正写入。
 *
 * @param {{token:string,app?:string}} boot 页面启动时由服务端传入的信息（访问令牌；运行在哪个代理工具里，没传就当 Surge）
 */
export function client(boot, makeHistory) {
	"use strict";

	const SEP = " · ";
	const SVG_NS = "http://www.w3.org/2000/svg";
	const app = document.getElementById("app");
	const layer = document.getElementById("layer");
	const tool = boot.app || "Anywhere";
	/** 面板之外的另一份配置：Surge 的模块参数、Loon 的插件参数、Stash 的覆写参数；Quantumult X 没有，退回内置默认值 */
	const source = {name:"规则集参数", reset:"改用 Anywhere 规则集参数里的值"};

	/** 服务端的最新数据（设置、服务商清单、接管项、统计、请求记录、运行状态） */
	let view = null;
	/** 改过但还没保存的项：名称 → 文字。密钥项为空字符串表示「要清除」 */
	let draft = {};
	let saving = false;
	let toastTimer = 0;
	/** 只属于界面的临时状态 */
	const ui = { page: "overview", open: {}, promptMode: {}, testText: "", testResult: null, testBusy: false, drawText: "", drawResult: null, drawBusy: false, balanceBusy: false, sheet: null };

	/** 要当成元素属性（而不是网页标签属性）来设置的几项，它们的当前值和用户的操作有关 */
	const LIVE = new Set(["value", "disabled", "selected"]);

	/**
	 * 生成一个元素。子元素里的字符串一律变成文本节点（不会被当成网页代码）。
	 * @param {string} tag 标签名
	 * @param {object} [props] class、on 开头的事件、value / disabled / selected，其余都按网页标签属性设置；值为 null / false 的忽略
	 * @param {...unknown} kids 子元素或文字，可以嵌套数组
	 * @returns {HTMLElement} 元素
	 */
	const h = (tag, props, ...kids) => {
		const node = document.createElement(tag);
		for (const [name, value] of Object.entries(props || {})) {
			if (value === undefined || value === null || value === false) continue;
			if (name === "class") node.className = value;
			else if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
			else if (LIVE.has(name)) node[name] = value;
			else node.setAttribute(name, value === true ? "" : String(value));
		}
		node.append(...kids.flat(Infinity).filter(kid => kid !== undefined && kid !== null && kid !== false));
		return node;
	};

	/** 生成一个 SVG 元素（图标、进度条）。页面的内容安全策略不让写 style 属性，所以样式都靠 class 和 SVG 自己的属性 */
	const svg = (tag, attrs, ...kids) => {
		const node = document.createElementNS(SVG_NS, tag);
		for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
		node.append(...kids);
		return node;
	};

	// ---------- 图标（线条风格，颜色跟随文字） ----------

	const ICONS = {
		home: [["path", { d: "M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" }], ["polyline", { points: "9 22 9 12 15 12 15 22" }]],
		cpu: [["rect", { x: 4, y: 4, width: 16, height: 16, rx: 2 }], ["rect", { x: 9, y: 9, width: 6, height: 6 }], ["path", { d: "M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" }]],
		text: [["path", { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" }], ["polyline", { points: "14 2 14 8 20 8" }], ["path", { d: "M16 13H8M16 17H8M10 9H8" }]],
		toggle: [["rect", { x: 1, y: 5, width: 22, height: 14, rx: 7 }], ["circle", { cx: 16, cy: 12, r: 3 }]],
		sliders: [["path", { d: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" }]],
		message: [["path", { "fill-rule": "evenodd", fill: "currentColor", stroke: "none", d: "M12 3.8c4.97 0 9 3.36 9 7.5 0 4.14-4.03 7.5-9 7.5-1.26 0-2.46-.22-3.55-.61L3.4 20.2l1.68-4.73A6.83 6.83 0 0 1 3 11.3c0-4.14 4.03-7.5 9-7.5Zm-3.4 6.35a1.15 1.15 0 1 0 0 2.3 1.15 1.15 0 0 0 0-2.3Zm3.4 0a1.15 1.15 0 1 0 0 2.3 1.15 1.15 0 0 0 0-2.3Zm3.4 0a1.15 1.15 0 1 0 0 2.3 1.15 1.15 0 0 0 0-2.3Z" }]],
		pen: [["path", { fill: "currentColor", stroke: "none", d: "M16.6 3.6l3.8 3.8-1.5 1.5-3.8-3.8 1.5-1.5ZM14.1 6.1l3.8 3.8-8.1 8.1-5.2 1.2 1.2-5.2 8.3-7.9ZM11.5 18.7h8a.95.95 0 0 1 0 1.9h-8a.95.95 0 0 1 0-1.9Z" }]],
		eye: [["path", { "fill-rule": "evenodd", fill: "currentColor", stroke: "none", d: "M2 12C5.5 5.5 18.5 5.5 22 12 18.5 18.5 5.5 18.5 2 12Zm10-3.9a3.9 3.9 0 1 0 0 7.8 3.9 3.9 0 0 0 0-7.8Zm0 1.8a2.1 2.1 0 1 1 0 4.2 2.1 2.1 0 0 1 0-4.2Z" }]],
		user: [["circle", { cx: 12, cy: 7.8, r: 4, fill: "currentColor", stroke: "none" }], ["path", { fill: "currentColor", stroke: "none", d: "M12 13.4c4.4 0 7.8 1.8 7.8 5.2 0 .9-.7 1.6-1.6 1.6H5.8c-.9 0-1.6-.7-1.6-1.6 0-3.4 3.4-5.2 7.8-5.2Z" }]],
		model_gemini: [["path", { fill: "currentColor", stroke: "none", d: "M12 .9C12 8.7 8.7 12 .9 12 8.7 12 12 15.3 12 23.1 12 15.3 15.3 12 23.1 12 15.3 12 12 8.7 12 .9Z" }]],
		model_openai: [["path", { "stroke-width": 1.92, d: "M9.15 13.65L9.15 6.81A4.28 4.28 0 0 1 17.53 5.63M9.15 10.35L15.07 6.94A4.28 4.28 0 0 1 20.28 13.61M12 8.71L17.92 12.13A4.28 4.28 0 0 1 14.75 19.98M14.85 10.35L14.85 17.19A4.28 4.28 0 0 1 6.47 18.37M14.85 13.65L8.93 17.06A4.28 4.28 0 0 1 3.72 10.39M12 15.29L6.08 11.87A4.28 4.28 0 0 1 9.25 4.02" }]],
		model_claude: [["circle", { cx: 12, cy: 12, r: 2.55, fill: "currentColor", stroke: "none" }], ["path", { "stroke-width": 2.05, d: "M12 10.3L12 1.3M12.82 10.51L16.22 4.39M13.44 11.1L20.9 6.44M13.7 11.91L20.49 11.56M13.53 12.75L21.53 16.65M12.93 13.43L16.79 19.38M12.06 13.7L12.37 22.69M11.2 13.5L7.96 19.59M10.57 12.93L3.19 17.72M10.3 12.06L3.31 12.3M10.5 11.2L2.82 7.12M11.12 10.54L7.57 4.63" }]],
		model_grok: [["path", { "stroke-width": 2.22, d: "M5.36 16.65A8.1 8.1 0 0 1 16.41 5.21M18.64 7.35A8.1 8.1 0 0 1 7.59 18.79" }], ["path", { fill: "currentColor", stroke: "none", d: "M2.1 21.9L11.02 11.22 21.9 2.1 12.98 12.78Z" }]],
		model_deepseek: [["path", { "fill-rule": "evenodd", fill: "currentColor", stroke: "none", d: "M8.47 9.83C10.63 5.27 15.99 3.68 20.32 5.73C23.29 7.21 23.74 10.75 21.92 13.71C19.64 17.36 14.62 18.73 10.29 17.13C7.1 15.88 4.93 13.25 4.13 10.06C2.77 10.97 1.4 11.2 0.6 10.52C1.28 8.69 2.65 7.55 4.13 7.33C3.22 5.73 2.99 4.13 3.56 2.88C5.27 3.56 6.3 5.16 6.41 7.1C6.53 8.69 7.33 9.95 8.47 9.83ZM14.39 16.45C13.48 19.41 11.43 21.01 9.49 21.12C10.4 19.18 11.2 17.59 11.66 15.99ZM9.93 13.68L10.82 14.36L11.78 14.93L12.79 15.36L13.85 15.66L14.93 15.82L16.03 15.83L17.12 15.69L18.19 15.41L19.23 14.98L20.22 14.43L21.16 13.75L22.04 12.95L21.79 12.64L20.81 13.22L19.83 13.68L18.85 14.03L17.88 14.29L16.91 14.46L15.95 14.55L15 14.56L14.05 14.49L13.09 14.34L12.12 14.09L11.16 13.74L10.2 13.29ZM18.73 8.01a1.14 1.14 0 1 0 0 2.28 1.14 1.14 0 0 0 0 -2.28Z" }]],
		model_generic: [["polyline", { points: "4.2 6.8 10.6 12 4.2 17.2", "stroke-width": 2.6 }], ["line", { x1: 12.6, y1: 17.2, x2: 20, y2: 17.2, "stroke-width": 2.6 }]],
		alert: [["path", { d: "M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" }], ["path", { d: "M12 9v4M12 17h.01" }]],
		chevron: [["polyline", { points: "9 18 15 12 9 6" }]],
		bolt: [["polygon", { points: "13 2 3 14 12 14 11 22 21 10 12 10 13 2" }]],
	};

	/** 画一个图标。size 是边长（像素） */
	const icon = (name, size) =>
		svg("svg", { viewBox: "0 0 24 24", width: size || 20, height: size || 20, fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: "ic" }, ...ICONS[name].map(([tag, attrs]) => svg(tag, attrs)));

	/** 细长的进度条：宽度写成百分比，放在 SVG 的属性里 */
	const meter = (percent, tone) =>
		svg("svg", { width: "100%", height: 4, class: "meter", role: "img", "aria-label": "成功率 " + percent + "%" }, svg("rect", { class: "track", width: "100%", height: 4, rx: 2 }), svg("rect", { class: "fill " + tone, width: percent + "%", height: 4, rx: 2 }));

	/**
	 * 调用 Anywhere 里的接口。永远不会抛出：失败时返回 { ok: false, error }。
	 * @param {string} action 操作名
	 * @param {object} [body] 提交的内容
	 * @returns {Promise<object>} 接口返回的内容
	 */
	const api = async (action, body) => {
		try {
			if (view && action !== "state")
				body={...body,expected:view.settingsVersion};
			const utf8 = new TextEncoder();
			const unhex = s => Uint8Array.from(s.match(/../g), pair => parseInt(pair,16));
			const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2,"0")).join("");
			const decode = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
			const key = await crypto.subtle.importKey("raw",unhex(boot.token),"AES-GCM",false,["encrypt","decrypt"]);
			const iv = crypto.getRandomValues(new Uint8Array(12));
			const packed = new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:utf8.encode(action)},key,utf8.encode(JSON.stringify(body || {}))));
			let binary = "";
			for(let i=0;i<packed.length;i+=8192) binary += String.fromCharCode(...packed.subarray(i,i+8192));
			const response = await fetch("api/" + action,{
				method:"POST", credentials:"omit", cache:"no-store", redirect:"error",
				headers:{"Content-Type":"application/json"}, body:JSON.stringify({iv:hex(iv),data:btoa(binary)})
			});
			if (response.status === 401) {
				expire();
				return {ok:false,error:"会话已过期，请刷新面板。"};
			}
			if (!response.ok) throw new Error("panel");
			const box = await response.json();
			const ciphertext = decode(box.data);
			const full = new Uint8Array(ciphertext.length + 16);
			full.set(ciphertext);
			full.set(decode(box.tag),ciphertext.length);
			const plain = await crypto.subtle.decrypt({name:"AES-GCM",iv:unhex(box.iv),additionalData:utf8.encode("reply:"+hex(iv))},key,full);
			return JSON.parse(new TextDecoder().decode(plain));

		} catch {
			return { ok: false, error: "连不上 " + tool + "。请确认 " + tool + " 正在运行。" };
		}
	};

	// ---------- 数据 ----------

	const saved = name => view.values[name] ?? "";
	const val = name => (Object.hasOwn(draft, name) ? draft[name] : saved(name));
	const isSecret = name => Object.hasOwn(view.secrets, name);
	// 自定义服务商：编号清单和每一项设置都在 values 里（名字的规则见 src/custom.mjs），草稿里改了的也算
	const fieldName = (id, field) => "Custom_" + id + "_" + field;
	const idsOf = read => read("CustomIds").split(",").filter(Boolean);
	const formatInfo = id => view.formats.find(item => item.id === id) || view.formats[0];
	/** 一份自定义服务商，整理成和内置服务商差不多的样子（read 决定读草稿 val 还是读已保存的 saved）。OpenAI 兼容和 Responses 格式的能画图 */
	const customItem = (id, read) => {
		const format = read(fieldName(id, "Format")) || "openai";
		return { id: "custom:" + id, cid: id, custom: true, label: read(fieldName(id, "Name")) || "未命名服务商", arg: "Custom_" + id + "_", model: "", format, image: format === "openai" || format === "responses" ? { model: "" } : null };
	};
	const providers = read => [...view.providers, ...idsOf(read).map(id => customItem(id, read))];
	/** Provider 还指着一份已经删掉的自定义服务商 */
	const missingItem = raw => ({ id: raw, label: "已删除的服务商", arg: "Missing_", model: "", missing: true, image: null });
	const pickProvider = (read, name) => providers(read).find(item => item.id === read(name)) || (read(name).startsWith("custom:") ? missingItem(read(name)) : null);
	const provider = () => pickProvider(val, "Provider") || view.providers[0];
	const savedProvider = () => pickProvider(saved, "Provider") || view.providers[0];
	const imageProvider = () => providers(val).find(item => item.id === val("ImageProvider")) || null;
	const keyName = item => item.arg + "Key";
	const modelName = item => item.arg + "Model";
	/** 密钥可以不填：自己搭的中转、自定义服务商 */
	const keyOptional = item => item.relay || item.custom;
	const seconds = ms => (ms / 1000).toFixed(1) + " 秒";
	/** 这一项接管现在是不是打开（含还没保存的修改） */
	const featureOn = item => val(item.arg) !== "0";
	const featureName = id => view.features.find(item => item.id === id)?.name || id;

	/**
	 * 记下一项修改。改回原来的值就不再算修改；密钥项留空表示不动。
	 * @param {string} name 设置项名称
	 * @param {string} value 现在填的文字
	 */
	const edit = (name, value, clear=false) => {
		if(ui.testResult){ui.testResult=null;renderOne("test");}
		ui.drawResult=null;ui.revision=(ui.revision||0)+1;
		const reenteredBody = name.endsWith("_Body") && Object.hasOwn(draft,name.slice(0,-4)+"URL");
		if (!clear && !reenteredBody && (isSecret(name) ? value === "" : value === saved(name))) delete draft[name];
		else draft[name] = value;
		syncBar();
	};

	// ---------- 通用小部件 ----------

	const label = text => h("span", { class: "label" }, text);
	const grow = (...kids) => h("div", { class: "grow" }, ...kids);
	const foot = text => h("p", { class: "foot" }, text);
	const row = (...kids) => h("div", { class: "row" }, ...kids);
	const list = rows => h("div", { class: "list" }, rows.filter(Boolean));
	const staticRow = (title, value, tone) => row(label(title), h("span", { class: "value " + (tone || "") }, value));
	const wait = text => h("div", { class: "row wait" }, h("span", { class: "spin" }), text);
	const badge = (text, tone) => h("span", { class: "badge " + (tone || "") }, text);
	const readAttr = (selector, attr) => document.querySelector?.(selector)?.getAttribute(attr) || "";
	const brandIcons = (() => {
		const light = readAttr('link[rel="icon"][media*="light"]', "href") || readAttr('link[rel="icon"]', "href");
		const dark = readAttr('link[rel="icon"][media*="dark"]', "href") || light;
		return light ? { light, dark } : null;
	})();
	const picture = (pair, cls) =>
		h(
			"picture",
			{ class: cls },
			h("source", { media: "(prefers-color-scheme: dark)", srcset: pair.dark }),
			h("img", { src: pair.light, alt: "" }),
		);
	const MODEL_BUILTINS = new Set(["gemini", "openai", "claude", "grok", "deepseek"]);
	const MODEL_RULES = [
		["gemini", /gemini|gemma|imagen|veo|learnlm/i],
		["claude", /claude|anthropic/i],
		["grok", /grok|\bx\.ai\b|\bxai\b/i],
		["deepseek", /deepseek/i],
		["openai", /\bgpt|chatgpt|openai|\bo[134](?:[-_]|$)|dall-e/i],
	];
	const resolveModelKey = (item, config) => {
		if (item && !item.relay && !item.custom && !item.missing && MODEL_BUILTINS.has(item.id)) return item.id;
		const url = item?.relay ? saved("RelayURL") : item?.custom ? saved(fieldName(item.cid, "URL")) : "";
		const text = [config?.model, config?.label, item?.label, url].filter(Boolean).join(" ");
		for (const [key, pattern] of MODEL_RULES) {
			if (pattern.test(text)) return key;
		}
		return "generic";
	};
	const chip = (name, tone) => h("span", { class: "chip" + (tone ? " " + tone : ""), "data-icon": name }, icon(name, 22));
	const modelChip = (item, config) => {
		const key = resolveModelKey(item, config);
		return h("span", { class: "chip", "data-model": key }, icon("model_" + key, 33));
	};
	const linkButton = (text, onclick) => h("button", { type: "button", class: "link", onclick }, text);

	/** 按钮。primary 是主要操作（实心），danger 是危险操作（红色），small 是小号；加载转圈时附加 iconic 类让文字保持正中不跳动 */
	const button = ({ text, onclick, primary, danger, small, disabled, busy }) =>
		h("button", { type: "button", class: "btn" + (primary ? " primary" : "") + (danger ? " danger" : "") + (small ? " small" : "") + (busy ? " iconic" : ""), disabled: Boolean(disabled || busy), onclick }, busy ? h("span", { class: "spin" }) : null, text);

	/** 一行按钮 */
	const actionRow = (...buttons) => h("div", { class: "row actions" }, ...buttons);

	/** 卡片：标题 + 说明 + 右上角的操作；后面是任意内容 */
	const card = ({ title, hint, action }, ...body) => h("section", { class: "card" }, title ? h("div", { class: "card-head" }, grow(h("h2", {}, title), hint ? h("p", { class: "hint" }, hint) : null), action || null) : null, ...body);

	/** 卡片 + 一组行 + 底部说明 */
	const group = (title, rows, footer, hint) => card({ title, hint }, list(rows), footer ? foot(footer) : null);

	/** 一行输入框：左边是名称，右边填内容 */
	const textRow = ({ title, name, placeholder, numeric, after, onedit }) => {
		const input = h("input", {
			type: "text",
			value: val(name),
			placeholder,
			autocomplete: "off",
			autocapitalize: "off",
			autocorrect: "off",
			spellcheck: "false",
			inputmode: numeric ? "numeric" : null,
			enterkeyhint: "done",
			oninput: () => {
				edit(name, input.value);
				onedit?.(input.value);
			},
		});
		return row(h("span", { class: "label", onclick: () => input.focus() }, title), input, after);
	};

	/** 密钥输入框：已保存的密钥只显示遮住的样子，留空表示不改；输入的内容在界面上用圆点遮住 */
	const secretRow = (title, item) => {
		const name = keyName(item);
		const info = view.secrets[name];
		const clearing = Object.hasOwn(draft, name) && draft[name] === "";
		let hint = keyOptional(item) ? "没有可以留空" : "必填";
		if (info) hint = "已填写" + (info.hint ? " " + info.hint : "");
		if (clearing) hint = "保存后会清除";
		const input = h("input", {
			type: "password",
			class: "secret",
			value: Object.hasOwn(draft, name) ? draft[name] : "",
			placeholder: hint,
			autocomplete: "off",
			autocapitalize: "off",
			autocorrect: "off",
			spellcheck: "false",
			enterkeyhint: "done",
			oninput: () => edit(name, input.value),
		});
		return row(h("span", { class: "label", onclick: () => input.focus() }, title), input);
	};

	/** 「清除密钥」按钮：只在这把密钥已经保存、而且这次还没动它的时候出现 */
	const clearKeyRow = (item, cardId) =>
		view.secrets[keyName(item)] && !Object.hasOwn(draft, keyName(item))
			? actionRow(
					button({
						text: "清除密钥",
						small: true,
						danger: true,
						onclick: () => {
							edit(keyName(item),"",true);
							renderOne(cardId);
						},
					}),
				)
			: null;

	/** 下拉选择：点一下弹出系统自带的选择器 */
	const selectRow = ({ title, name, options, fallback, after, intercept }) => {
		const original = val(name) || fallback || "";
		const choices = options.some(option => option.value === original) ? options : [...options, { value: original, label: original }];
		const select = h(
			"select",
			{
				"aria-label": title,
				onchange: () => {
					// intercept 返回 true：选的这一项不是一个值（比如「添加服务商」），做它自己的事，下拉框退回原来的选择
					if (intercept?.(select.value)) {
						select.value = original;
						return;
					}
					edit(name, select.value);
					after();
				},
			},
			choices.map(option => h("option", { value: option.value, selected: option.value === original }, option.label)),
		);
		return h("div", { class: "row chevron" }, label(title), h("span", { class: "value" }, choices.find(option => option.value === original).label), select);
	};

	/** 分段选择（两三个选项） */
	const segmented = (options, current, onpick) =>
		h(
			"div",
			{ class: "segmented", role: "group" },
			options.map(option => h("button", { type: "button", "aria-pressed": option.value === current ? "true" : "false", onclick: () => onpick(option.value) }, option.label)),
		);

	/** 整行宽的多行输入框 */
	const areaRow = ({ title, hint, value, placeholder, readonly, rows, oninput }) =>
		h("div", { class: "row block" }, title ? h("p", { class: "sublabel" }, title) : null, h("textarea", { value, placeholder, rows, readonly: readonly ? true : null, spellcheck: "false", autocapitalize: "off", autocorrect: "off", "aria-label": title || null, oninput }), hint ? h("p", { class: "hint" }, hint) : null);

	/** 测试结果：第一行是状态，下面是内容 */
	const resultRow = ({ ok, meta, body, image }) =>
		h("div", { class: "row block result " + (ok ? "good" : "bad") }, h("div", { class: "meta" }, meta), body ? h("div", { class: "reply" }, body) : null, image ? h("img", { src: image, alt: "测试画出的图片" }) : null);

	/** 开关：点一下在打开和关闭之间切换 */
	const switchControl = (on, name, onchange) =>
		h("button", { type: "button", class: "switch", role: "switch", "aria-checked": on ? "true" : "false", "aria-label": name, onclick: () => onchange(!on) }, h("span", { class: "knob" }));

	/** 自定义的确认框：比浏览器自带的 confirm 好看，也不会写着「某某网站显示」。返回 Promise<boolean> */
	const ask = (title, message, options) =>
		new Promise(resolve => {
			const { confirm, danger } = { confirm: "确定", danger: false, ...options };
			const finish = answer => {
				mask.remove();
				resolve(answer);
			};
			const mask = h(
				"div",
				{
					class: "mask center",
					onclick: event => {
						if (event.target === mask) finish(false);
					},
				},
				h("div", { class: "dialog", role: "alertdialog", "aria-label": title }, h("h3", {}, title), h("p", {}, message), h("div", { class: "actions" }, button({ text: "取消", onclick: () => finish(false) }), button({ text: confirm, primary: !danger, danger, onclick: () => finish(true) }))),
			);
			layer.append(mask);
		});

	// ---------- 概览页 ----------

	/** 一类请求在界面上用的图标 */
	const FEATURE_ICON = { chat: "message", compose: "pen", vision: "eye", account: "user" };

	/** 测试结果（概览和模型页共用） */
	const testResultRow = result => {
		const meta = [result.draft?"草稿":"已保存配置",result.ok ? "成功" : "失败", result.ms === undefined ? "" : seconds(result.ms), result.label ? result.label + SEP + result.model : ""].filter(Boolean).join(SEP);
		return resultRow({ ok: result.ok, meta, body: result.ok ? result.reply || "（模型没有返回内容）" : result.error });
	};

	const tile = (name, value, note, extra) => h("div", { class: "tile" }, h("p", { class: "k" }, name), h("p", { class: "v" }, value), extra || null, h("p", { class: "s" }, note));

		const hasDraft=()=>Object.keys(draft).length>0;
	const chatOn=()=>view.features.some(f=>f.id==="chat"&&f.enabled);
	const heroCard=()=>{
		const {config,status,host}=view;
		const recent=view.history.find(e=>e.feature==="chat");
		const ready=config.ok;
		const tested=status.testOk===true;
		const label= !ready?"待配置":tested?"连接成功":status.testOk===false?"测试失败":"待测试";
		const summary=!ready ? config.error : !chatOn()?"当前由千问回答，前往「接管」开启 Siri 对话。":
			!recent?"对 Siri 说「问千问，为什么会有彩虹？」然后回到这里查看结果。":null;
		return card({},
			h("div",{class:"hero"},modelChip(savedProvider(),config),
				grow(h("p",{class:"eyebrow"},ready?config.label+" · 当前配置":"配置待确认"),
				h("p",{class:"big"},ready?config.model:"选择对话模型")),
				badge(label,tested?"good":status.testOk===false?"bad":"")),
			missing() ? actionRow(button({text:"网页配置缺失 · 查看恢复选项",primary:true,onclick:()=>go("settings")})) :
			view.native.unbound || !view.saved.length && !ready ? actionRow(linkButton("检查原生参数和备份",()=>go("settings"))) : null,
			summary?foot(summary):null,
			list([host&&staticRow("服务地址",host),status.test&&staticRow("连接测试",status.test,status.testOk?"good":"bad"),
			status.balanceSupported&&row(h("span",{class:"label"},"余额"),grow(status.balance||"暂无"),linkButton("刷新",refreshBalance))]),
			actionRow(button({text:ready?"测试已保存配置":"去配置模型",primary:true,busy:ui.testBusy,onclick:ready?()=>runTest(true):()=>go("models")}),
				ready?button({text:"模型设置",onclick:()=>go("models")}):null),
			ui.testBusy?wait("正在测试连接…"):ui.savedResult?testResultRow(ui.savedResult):null,
			hasDraft()?foot("有未保存的修改。Siri 仍使用上方配置。"):null);
	};
	const recentCard=()=>{
		const last=view.history.find(e=>e.feature==="chat");
		return card({title:"最近一次 Siri 请求",action:linkButton("刷新",reloadStatus)},
			last?list([logRow(last),last.host&&staticRow("实际服务",last.host),last.backup&&staticRow("已用备用模型",String(last.primaryCode)),last.tokens!=null&&staticRow("Token 用量",String(last.tokens))]):
			foot("本次连接尚未记录到 Siri 对话。若已经提问，请检查 MITM 开关、证书和同域名规则。"));
	};
	const statsCard=()=>{
		const s=view.stats;
		const latest=view.history.filter(x=>!x.pass);
		const map=new Map();
		for(const item of latest){
			const k=[item.label,item.model].filter(Boolean).join(" · ")||"未配置";
			const a=map.get(k)||{ms:0,n:0};
			a.ms+=item.ms||0;a.n++;map.set(k,a);
		}
		const today=view.week.at(-1);
		const top=Math.max(1,...view.week.map(x=>x.count));
		return card({title:"使用统计",hint:"当前隧道 · 不含连接测试"},
			h("div",{class:"stats"},tile("处理请求",s.total+" 次","放行 "+s.passed+" 次"),
			tile("成功率",s.rate===null?"—":s.rate+"%",s.ok+" 成功 · "+s.fail+" 失败")),
			s.total?list([staticRow("平均耗时",s.average||"—"),...Array.from(map,([name,a])=>staticRow(name,a.n+" 次 · "+Math.round(100*a.n/latest.length)+"% · "+seconds(a.ms/a.n))) ]):null,
			latest.length?foot("平均耗时取最近 20 条记录中的成功请求。各模型占比与均耗时包含失败请求。"):null,
			today?h("div",{class:"week"},view.week.map(d=>h("div",{},h("b",{},d.count),svg("svg",{width:20,height:44},svg("rect",{x:1,y:44-42*d.count/top,width:18,height:42*d.count/top,rx:4,fill:"currentColor"})),h("span",{},d.date.slice(5))))):null,
			today?list([staticRow("今日调用",today.count+" 次 · 成功 "+today.ok),
				staticRow("已知 Token",today.metered?today.tokens+" · "+today.metered+" 次":"暂无用量"),
				staticRow("今日估算",today.priced?"$"+today.cost.toFixed(6)+" · "+today.priced+" 次":"未计价")]):
			foot("设置中可开启本地七日汇总。"));
	};

	const takeoverCard = () =>
		card(
			{ title: "接管状态", action: linkButton("管理", () => go("features")) },
			list(view.features.map(item => row(chip(FEATURE_ICON[item.id], item.enabled ? "" : "muted"), grow(label(item.name)), badge(item.enabled ? "已开启" : "交给千问", item.enabled ? "good" : "")))),
		);

	const logRow = entry => {
		const tone = entry.pass ? "muted" : entry.ok ? "good" : "bad";
		const name = (entry.backup?"备用 · ":"")+featureName(entry.feature) + (entry.kind === "image" ? SEP + "绘图" : "");
		const detail = entry.pass ? [entry.when, "原样交给千问"] : [entry.when, entry.seconds, entry.chars ? entry.chars + " 字" : "", entry.model,entry.host,entry.tokens==null?"":entry.tokens+" tokens"];
		return h(
			"div",
			{ class: "row log" },
			chip(FEATURE_ICON[entry.feature] || "message", tone),
			grow(h("p", { class: "l1" }, name), h("p", { class: "l2" }, detail.filter(Boolean).join(SEP)), entry.error ? h("p", { class: "err" }, entry.error) : null),
			badge(entry.pass ? "放行" : entry.ok ? "成功" : "失败", tone),
		);
	};

	const historyCard = () => {
		const items = view.history.slice(0, 8);
		return card(
			{ title: "最近请求", hint: items.length ? "最近 " + items.length + " 条" : "", action: items.length ? linkButton("清除", clearStats) : null },
			items.length ? list(items.map(logRow)) : h("div", { class: "empty" }, h("p", { class: "t" }, "还没有请求"), h("p", {}, "用 Siri、写作工具或视觉智能问一次，这里就会有记录。")),
		);
	};

	// ---------- 模型页 ----------

	const ADD = "__add__";
	const MODEL_HINT = "";

	/** 下拉框里要有的选项：内置的和自定义的；当前值指着一份已经删掉的自定义服务商时，补一项「已删除」，免得显示成一串编号 */
	const providerOptions = (name, first) => {
		const raw = val(name);
		const options = [...first, ...providers(val).filter(entry => name !== "ImageProvider" || entry.image).map(entry => ({ value: entry.id, label: entry.label }))];
		if (raw.startsWith("custom:") && !options.some(option => option.value === raw)) options.push({ value: raw, label: "（已删除，请重选）" });
		return options;
	};

	/** 对话用的服务商下拉框：最后一项「添加服务商」不是一个值，点它会弹出模板列表 */
	const providerRow = () =>
		selectRow({
			title: "服务商",
			name: "Provider",
			options: [...providerOptions("Provider", []), { value: ADD, label: "+ 添加服务商……" }],
			after: renderPage,
			intercept: value => {
				if (value !== ADD) return false;
				openTemplates();
				return true;
			},
		});

	/** 一份自定义服务商的卡片：名称、接口格式、地址、模型、密钥，高级选项折叠着，最后是删除 */
	const customCard = item => {
		const id = item.cid;
		const field = name => fieldName(id, name);
		const info = formatInfo(item.format);
		const open = Boolean(ui.open["adv:" + id]);
		const changed = ["Vision", "UserAgent", "Headers", "Body", "TokensField"].filter(name => val(field(name)) && val(field(name)) !== "auto").length;
		const toggleAdvanced = () => {
			ui.open["adv:" + id] = !open;
			renderOne("model");
		};
		// 改名字时，上面服务商下拉框里的名字跟着变（原地改文字，不重画整张卡片，免得输入框丢了焦点）
		const picker = providerRow();
		const shown = picker.querySelector(".value");
		const entry = [...picker.querySelector("select").children].find(option => option.value === item.id);
		const rename = text => {
			shown.textContent = text.trim() || "未命名服务商";
			entry.textContent = text.trim() || "未命名服务商";
		};
		const rows = [
			picker,
			textRow({ title: "名称", name: field("Name"), placeholder: "给它起个名字", onedit: rename }),
			selectRow({ title: "接口格式", name: field("Format"), options: view.formats.map(entry => ({ value: entry.id, label: entry.label })), fallback: "openai", after: () => renderOne("model") }),
			textRow({ title: "地址", name: field("URL"), placeholder: info.urlPlaceholder }),
			textRow({ title: info.modelTitle, name: field("Model"), placeholder: "必填", after: item.format === "azure" ? null : linkButton("选择", () => pickModel("chat")) }),
			secretRow("密钥", item),
			clearKeyRow(item, "model"),
			h(
				"div",
				{
					class: "row disclosure",
					role: "button",
					tabindex: "0",
					"aria-expanded": open ? "true" : "false",
					onclick: toggleAdvanced,
					onkeydown: event => {
						if (event.key !== "Enter" && event.key !== " ") return;
						event.preventDefault();
						toggleAdvanced();
					},
				},
				label("高级选项"),
				h("span", { class: "value" }, changed ? "已设置 " + changed + " 项" : "默认"),
				h("span", { class: "chev" }, icon("chevron", 18)),
			),
		];
		if (open) {
			rows.push(
				selectRow({
					title: "识图能力",
					name: field("Vision"),
					options: [
						{ value: "auto", label: "自动（按能识图处理）" },
						{ value: "yes", label: "能识图" },
						{ value: "no", label: "不能识图" },
					],
					fallback: "auto",
					after: () => {},
				}),
				textRow({ title: "User-Agent", name: field("UserAgent"), placeholder: view.defaults.userAgent }),
				areaRow({ title: "额外请求头", hint: view.secrets[field("Headers")] ? (draft[field("Headers")] === "" ? "保存后清除" : "已填写，留空沿用。输入新内容会整体替换。") : "每行一个请求头，值只能是英文。", value: val(field("Headers")), placeholder: "HTTP-Referer: https://example.com\nX-Title: Siri", rows: 3, oninput: event => edit(field("Headers"), event.target.value) }),
				view.secrets[field("Headers")] && actionRow(linkButton("清除额外请求头",()=>{edit(field("Headers"),"",true);renderOne("model");})),
				areaRow({ title: "额外请求体参数", hint: "请勿填写密钥。JSON 参数会合并进每次请求，更换地址时请重新填写或清空。\n推理模型想关掉思考，一般在这里加一个参数，具体看服务商的文档。", value: val(field("Body")), placeholder: '{"enable_thinking": false}', rows: 3, oninput: event => edit(field("Body"), event.target.value) }),
			);
			if (item.format === "openai" || item.format === "azure") {
				rows.push(
					selectRow({
						title: "长度字段",
						name: field("TokensField"),
						options: [
							{ value: "", label: "默认（max_tokens）" },
							{ value: "max_tokens", label: "max_tokens" },
							{ value: "max_completion_tokens", label: "max_completion_tokens" },
						],
						after: () => {},
					}),
				);
			}
		}
		rows.push(actionRow(button({ text: "删除这个服务商", small: true, danger: true, onclick: () => deleteCustom(id) })));
		return group("对话模型", rows, info.note + (open ? "\n「长度字段」只在设置了回答长度上限时才会用到。" : ""), MODEL_HINT);
	};

	const modelCard = () => {
		const item = provider();
		if (item.custom) return customCard(item);
		const rows = [providerRow()];
		if (item.missing) return group("对话模型", rows, "这个服务商已经删除了，请重新选一家。", MODEL_HINT);
		if (item.relay) {
			rows.push(textRow({ title: "地址", name: "RelayURL", placeholder: "https://example.com/v1" }));
			rows.push(
				row(
					label("接口格式"),
					segmented(
						[
							{ value: "openai", label: "OpenAI" },
							{ value: "anthropic", label: "Claude" },
							{ value: "responses", label: "OpenAI Responses" },
						],
						val("RelayFormat") || "openai",
						pick => {
							edit("RelayFormat", pick);
							renderOne("model");
						},
					),
				),
			);
		}
		rows.push(textRow({ title: "模型", name: modelName(item), placeholder: item.model || "必填", after: linkButton("选择", () => pickModel("chat")) }));
		rows.push(secretRow("密钥", item), clearKeyRow(item, "model"));
		return group("对话模型", rows, item.relay ? "自己搭的中转不需要密钥时，密钥可以留空。\n地址写到 /v1 为止，只写域名会自动补上 /v1。更换地址时请重新填写密钥。" : "密钥在服务商的开发者平台创建。\n网页版订阅的登录用不了。", MODEL_HINT);
	};

	const testCard = () =>
		card(
			{ title: "测试连接", hint: "直接试用上方未保存的设置。" },
			list([
				areaRow({ value: ui.testText, placeholder: "问点什么，不填就问「只回复：pong」", rows: 2, oninput: event => (ui.testText = event.target.value) }),
				actionRow(button({ text: "发送测试", primary: true, busy: ui.testBusy, onclick: ()=>runTest(false) })),
				ui.testBusy ? wait("正在等待回答，单次空闲上限 30 秒。") : ui.testResult ? testResultRow(ui.testResult) : null,
			]),
			foot("会带上 Siri 对话的系统提示词。"),
		);

	const imageCard = () => {
		const item = imageProvider();
		const chat = provider();
		const rows = [selectRow({ title: "服务商", name: "ImageProvider", options: providerOptions("ImageProvider", [{ value: "", label: "不画图" }]), after: renderPage })];
		if (item) {
			rows.push(textRow({ title: "模型", name: "ImageModel", placeholder: item.image.model || "必填", after: linkButton("选择", () => pickModel("image")) }));
			if (item.id !== chat.id) rows.push(secretRow("密钥", item), clearKeyRow(item, "image"));
			rows.push(areaRow({ value: ui.drawText, placeholder: "画什么，不填就画一只小企鹅", rows: 2, oninput: event => (ui.drawText = event.target.value) }));
			rows.push(actionRow(button({ text: "画一张试试", primary: true, busy: ui.drawBusy, onclick: runDraw })));
			if (ui.drawBusy) rows.push(wait("正在等待画图，单次空闲上限 30 秒。"));
			else if (ui.drawResult) {
				const result = ui.drawResult;
				const meta = [result.ok ? "成功" : "失败", result.ms === undefined ? "" : seconds(result.ms), result.label ? result.label + SEP + result.model : "", result.ok ? result.width + "×" + result.height + SEP + Math.round(result.size / 1024) + " KB" : ""].filter(Boolean).join(SEP);
				rows.push(resultRow({ ok: result.ok, meta, body: result.ok ? "" : result.error, image: result.ok ? "data:" + result.mime + ";base64," + result.b64 : null }));
			}
		}
		const same = item && item.id === chat.id ? "和对话用的是同一把密钥。\n" : "";
		return group("绘图", rows, item ? same + "对话模型需要支持工具调用，才能自己决定要不要画图。\n图片要小于 9 MB。" : "选一家，就能让 Siri 画图。\n画图和对话用同一家的密钥。");
	};

	// ---------- 提示词页 ----------

	/** 三份提示词：每一类请求一份 */
	const PROMPTS = {
		SystemPrompt: { title: "Siri 对话提示词", builtin: () => (val("ImageProvider") ? view.builtin.draw : view.builtin.plain), notes: "每次提问，手机上的当前时间会自动附在最后。" },
		ComposePrompt: { title: "写作工具提示词", builtin: () => view.builtin.compose, notes: "给写作工具里的「撰写」用。\n输出格式的要求（正文加三条修改建议）会自动附在后面，不用写。\n每次请求，手机上的当前时间会自动附在最后。" },
		VisionPrompt: { title: "视觉智能提示词", builtin: () => view.builtin.vision, notes: "给相机识图用，照片会连同提示词一起交给模型。\n每次请求，手机上的当前时间会自动附在最后。" },
	};

	/** 一份提示词：折叠着只显示是「内置」还是「自定义」，点开才能看和改。选自定义时先带出内置内容，方便在它的基础上改 */
	const promptCard = name => {
		const def = PROMPTS[name];
		const builtin = def.builtin();
		const mode = ui.promptMode[name] || (val(name) ? "custom" : "builtin");
		const open = Boolean(ui.open[name]);
		const toggleOpen = () => {
			ui.open[name] = !open;
			renderOne("prompt:" + name);
		};
		const head = h(
			"div",
			{
				class: "card-head click",
				role: "button",
				tabindex: "0",
				"aria-expanded": open ? "true" : "false",
				onclick: toggleOpen,
				onkeydown: event => {
					if (event.key !== "Enter" && event.key !== " ") return;
					event.preventDefault();
					toggleOpen();
				},
			},
			grow(h("h2", {}, def.title), h("p", { class: "hint" }, mode === "custom" ? "自定义" + SEP + Array.from(val(name) || builtin).length + " 字" : "使用内置")),
			badge(mode === "custom" ? "自定义" : "内置", mode === "custom" ? "accent" : ""),
			h("span", { class: "chev" }, icon("chevron", 18)),
		);
		const body = open
			? [
					list([
						row(
							segmented(
								[
									{ value: "builtin", label: "内置" },
									{ value: "custom", label: "自定义" },
								],
								mode,
								pick => {
									ui.promptMode[name] = pick;
									if (pick === "builtin") edit(name, "");
									renderOne("prompt:" + name);
								},
							),
						),
						mode === "custom" ? areaRow({ value: val(name) || builtin, rows: 12, oninput: event => edit(name, event.target.value) }) : areaRow({ value: builtin, rows: 9, readonly: true }),
					]),
					foot((mode === "custom" ? "上面是内置提示词，可以直接在它的基础上改。\n全部删掉就等于用内置的。\n" : "这是内置提示词。想自己写，点上面的「自定义」。\n") + def.notes),
				]
			: [];
		return h("section", { class: "card" + (open ? " open" : "") }, head, ...body);
	};

	// ---------- 接管页 ----------

	const introCard = () => h("div", { class: "intro" }, h("p", {}, "这里决定哪些请求交给你的模型。"), h("p", {}, "对话、撰写和识图按请求特征区分，账号名按账号接口识别。"), h("p", {}, "关掉的那一项，原样交给千问。"), h("p", {}, "默认只开启 Siri 对话，改完要点「保存」。"));

	// Keep a saved preview distinct from the last local reply. Neither confirms an iOS redraw.
	const accountDetails = () => {
		const hit = view.status.accountRequest;
		const enabled = saved("EnableAccount") === "1";
		const result = {
			replied: "已返回账号名",
			disabled: "开关关闭，已放行",
			passthrough: "带数据的 POST 已放行",
			failed: "处理失败，已放行",
		}[hit?.outcome];
		const rows = [
			staticRow("已保存开关", enabled ? "开启" : "关闭"),
			enabled && staticRow("账号名预览", view.status.accountName),
			staticRow("最近账号请求", hit ? hit.method + SEP + result : "本次未收到", hit?.outcome === "replied" ? "good" : ""),
			hit && staticRow("请求时间", new Date(hit.t).toLocaleString()),
		];
		const hint = Object.hasOwn(draft, "EnableAccount") || Object.hasOwn(draft, "AccountText")
			? "点「保存」后生效，预览使用已保存的设置。"
			: !enabled ? "开启并保存后，再回到 iPhone「设置 → 千问」。"
			: hit?.outcome === "replied" ? "本机已返回名称。若仍显示手机号，请核对请求时间。系统可能继续显示缓存的账号信息。"
			: hit?.outcome === "passthrough" ? "为避免拦截账号修改，带数据的请求会交给千问。"
			: "退出系统设置中的千问页面，再重新进入。若没有新记录，请检查是否有旧规则同时启用。";
		return h("div", {}, list(rows), foot(hint), actionRow(linkButton("刷新账号状态", reloadStatus)));
	};

	/** 一类接管：开关 + 说明（做什么、打开会怎样、关闭会怎样）+ 识别依据。当前的状态那一条会高亮 */
	const featureCard = item => {
		const on = featureOn(item);
		return h(
			"section",
			{ class: "card" },
			h(
				"div",
				{ class: "card-head" },
				chip(FEATURE_ICON[item.id], on ? "" : "muted"),
				grow(h("h2", {}, item.name), h("p", { class: "hint" }, "识别：" + item.basis)),
				switchControl(on, item.name, next => {
					edit(item.arg, next ? "1" : "0");
					renderOne("feature:" + item.id);
				}),
			),
			h("div", { class: "explain" }, h("p", { class: "summary" }, item.summary), h("p", { class: "state" + (on ? " active" : "") }, item.on), h("p", { class: "state" + (on ? "" : " active") }, item.off)),
			item.id === "account" ? accountDetails() : null,
		);
	};

	// ---------- 设置页 ----------

	const generalCard = () => {
		const levels = [
			["OFF", "关闭"],
			["ERROR", "只记错误"],
			["WARN", "警告（默认）"],
			["INFO", "信息"],
			["DEBUG", "调试"],
			["ALL", "全部"],
		].map(([value, text]) => ({ value, label: text }));
		const rows = [
			textRow({ title: "最多等待（秒）", name: "Timeout", placeholder: String(view.limits.timeout.default), numeric: true }),
			textRow({ title: "回答长度上限", name: "MaxTokens", placeholder: "不限制", numeric: true }),

			textRow({title:"图片下载域名",name:"ImageHost",placeholder:"仅允许可信域名"}),
			textRow({ title: "账号名", name: "AccountText", placeholder: "{model} · {balance}", onedit: () => renderOne("accountStatus") }),

		];
		return group(
			"通用",
			rows,
			"最多等待：要等模型写完才会显示，范围 " + view.limits.timeout.min + " 到 " + view.limits.timeout.max + "。\n模型请求遵循 Anywhere 分流规则。\n账号名：显示在 iOS 设置里千问的账号处。可以用 {provider} 服务商、{model} 模型名、{balance} 余额，用「 · 」隔开；某一段是空的就不显示。",
		);
	};

	const maintenanceCard = () => {
		const count = view.saved.filter(name => !name.startsWith("Custom")).length;
		const customs = idsOf(saved).length;
		return card(
			{ title: "维护" },
			list([actionRow(button({ text: "清除统计", onclick: clearStats }), button({ text: "恢复为" + source.name, danger: true, onclick: resetAll }))]),
			foot([count ? "面板里保存了 " + count + " 项设置，它们优先于" + source.name + "。" : "还没有在面板里保存过设置，现在用的都是" + source.name + "。", customs ? "另有 " + customs + " 个自定义服务商，恢复时会保留。" : ""].filter(Boolean).join("\n")),
		);
	};

	const aboutCard = () => card({ title: "关于" }, list([staticRow("版本", view.version || "开发版"), staticRow("运行位置", "你的手机（" + tool + " 本地）")]), foot("接管的请求在手机本地处理，不会发给千问。\n只有你选的模型服务商会收到问题。"));

	// ---------- 外观 ----------

	// 没有 siriGlass（旧页面、测试）就不显示「外观」
	const glassApi = () => (typeof siriGlass === "undefined" ? null : siriGlass);

	const lookCard = () => {
		const api = glassApi();
		if (!api) return null;
		const minimal = api.look().theme === "minimal";
		const themeRow = row(
			label("主题"),
			segmented(
				[
					{ value: "glass", label: "高斯模糊" },
					{ value: "minimal", label: "简约" },
				],
				minimal ? "minimal" : "glass",
				pick => {
					api.set({ theme: pick });
					renderOne("look");
				},
			),
		);
		return card(
			{ title: "外观" },
			list([themeRow]),
			foot(minimal ? "简约主题使用纯色分组卡片并关闭背景动效，更省电。\n保存在当前浏览器，浅色与深色跟随系统。" : "高斯模糊主题使用半透明磨砂卡片与柔光动态背景。\n保存在当前浏览器，浅色与深色跟随系统。"),
		);
	};

	// ---------- 应用壳：页面、头部、导航 ----------

	/** 页面 → 里面的卡片（id 就是 renderOne 用的名字） */
		const flag=(name,title,hint,cardId)=>row(grow(label(title),h("p",{class:"hint"},hint)),switchControl(val(name)==="1",title,next=>{
		edit(name,next?"1":"0");renderOne(cardId);
	}));
	const sceneCard=()=>{
		const options=providers(val).map(p=>({value:p.id,label:p.label}));
		const rows=[];
		for(const [prefix,title] of Object.entries({Compose:"写作工具",Vision:"视觉智能",Translate:"翻译",Think:"深度思考",Backup:"备用服务"})){
			const selected=providers(val).find(p=>p.id===val(prefix+"Route"));
			rows.push(selectRow({title,name:prefix+"Route",options:[{value:"",label:prefix==="Backup"?"未选择":"跟随对话"},...options],after:()=>renderOne("scenes")}));
			if(prefix!=="Backup" || selected)rows.push(textRow({title:title+"模型",name:prefix+"Model",placeholder:val(modelName(selected||provider()))||"继承服务商模型"}));
		}
		return card({title:"分场景模型",hint:"先在上方配置各服务商。模型 ID 留空时继承所选服务。"},
			list(rows),foot("翻译和深度思考分别用「翻译…」「深度思考…」触发。撰写和识图需在「接管」中开启。"),
			list([flag("VoiceRoute","语音切换","说「用 GPT 讲个故事」或「切换到 Gemini」。仅本段会话生效。","scenes"),
			flag("AutoBackup","允许备用服务","限流或临时服务错误时，最多向所选服务再发一次本轮文字。可能产生额外费用。","scenes"),
			val("AutoBackup")==="1"&&flag("RetryTimeout","超时也切换","主请求分配约六成时间。只在有剩余时间时尝试。","scenes")]),
			foot("语音指定优先。备用仅用于未开启绘图的普通文字对话，不带历史或照片。更换模型后将重新开始上下文。"));
	};
	const presets={
		"日常助手":"使用用户的语言，先直接回答，再提供一个实用建议。尽量简洁，适合语音朗读。",
		"简短回答":"用一到两句自然口语回答，省去开场白和 Markdown。",
		"专业翻译":"准确翻译用户提供的原文，保留数字、专名和语气。未指定目标语言时中英互译。只输出译文。",
		"编程助手":"先定位问题，给出简洁可验证的代码与测试方法。缺少环境信息时说明假设。",
		"商务写作":"保留事实、日期和行动项，使用礼貌、直接的商务表达。不编造信息。"
	};
	const presetCard=()=>card({title:"对话预设",hint:"选择后可继续编辑，保存后生效。"},
		h("div",{class:"presets"},Object.entries(presets).map(([text,prompt])=>button({text,small:true,onclick:()=>{
			edit("SystemPrompt",prompt);ui.promptMode.SystemPrompt="custom";ui.open.SystemPrompt=true;renderOne("prompt:SystemPrompt");toast("已加入草稿");
		}}))));
	const dedicatedCard=()=>{
    const p=provider(),m=val(modelName(p)).trim()||p.model;
    if(!m||p.missing)return card({title:"模型专属提示词"},foot("先在「模型」选择服务商并填写模型名称。"));
    const key=JSON.stringify([p.id,m]);
    const map=JSON.parse(val("ModelPrompts")||"{}");
    return card({title:"模型专属提示词",hint:p.label+" · "+m},
      areaRow({value:map[key]||"",placeholder:"留空时使用通用对话提示词",rows:4,oninput:event=>{
        const value=event.target.value;
        if(value.trim())map[key]=value;else delete map[key];
        edit("ModelPrompts",Object.keys(map).length?JSON.stringify(map):"");
      }}),foot("仅匹配此服务商和模型的对话，优先于通用预设。撰写和识图使用独立提示词。"));
  };
  const meterCard=()=>group("用量与费用",[
		flag("KeepDays","本地七日汇总","只保存每日合计，关闭并保存后删除。","meter"),
		textRow({title:"输入单价",name:"PriceIn",placeholder:"美元 / 百万 Token"}),
		textRow({title:"输出单价",name:"PriceOut",placeholder:"美元 / 百万 Token"})
	],"仅按当前默认模型、已知输入与输出用量估算。不含绘图、缓存差价或其他模型。更换模型时请核对单价。");
	const accountStatusCard=()=>card({title:"千问账号显示",hint:"在「接管」页开关，在下方「通用」里设置格式。"}, accountDetails());
	const diagCard=()=>card({title:"运行诊断",action:linkButton("刷新",reloadStatus)},
		list([staticRow("面板通信","已连接","good"),
			staticRow("当前模型",view.config.model||"未配置"),
			staticRow("模型测试",view.status.test||"尚未验证"),
			staticRow("识图能力",!view.config.ok?"待配置":view.capabilities.vision?"配置允许 · 待实测":"已关闭"),
			staticRow("绘图工具",view.capabilities.tools?"已配置 · 待实测":"未开启"),
			staticRow("图片缓存",Math.ceil(view.cache/1000)+" / 720 KB"),
			staticRow("最近错误",view.history.find(x=>x.error)?.error||"无记录")]),
		foot("连接测试会调用模型并计时，可能产生费用。打开面板只能证明面板请求已命中。"),
		actionRow(button({text:"测试已保存配置",busy:ui.testBusy,onclick:()=>runTest(true)})),
		ui.savedResult?testResultRow(ui.savedResult):null);
	async function update(action,data){
		if(hasDraft()||saving)return toast("请先保存或放弃草稿","bad");
		const previousId=view.recovery.id;
		const r=await api(action,data);
		if(!r.ok)return toast(r.error,"bad");
		view=r;ui.revision=(ui.revision||0)+1;ui.testResult=ui.savedResult=ui.drawResult=null;renderAll();syncBar();toast("已完成");
		if (["save","recover","preferNative"].includes(action)) {
			await backupCopy();
		}
		if(action==="clear" && data.target==="settings")forgetCopy(previousId);
	}
	async function removeData(target,title){
		if(await ask(title,target==="settings"?"将删除网页配置、密钥、方案、历史、缓存和当前恢复码的浏览器副本。原生参数和已下载文件保持不变。":"此操作无法撤销。",{confirm:"清除",danger:true})) await update("clear",{target});
	}
	const cleanupCard=()=>group("隐私与缓存",[
		actionRow(button({text:"清除对话",onclick:()=>removeData("chats","清除对话")}),button({text:"清除图片",onclick:()=>removeData("image","清除图片")})),
		actionRow(button({text:"清空网页数据",danger:true,onclick:()=>removeData("settings","清空网页数据")}))
	],"追问只在当前隧道保留短期文字，照片不写入对话缓存。网页密钥保存在 Anywhere 本地文件中。");
	const originCard=()=>card({title:"配置来源",hint:"下列字段由网页覆盖，其余使用规则集参数。恢复单项会立即生效。"},
		view.saved.length?list(view.saved.map(name=>row(grow(label(name)),linkButton("恢复",async()=>{
			const pair=["RelayURL","RelayKey"].includes(name);
			if(await ask(pair?"恢复原生中转地址和密钥":"恢复 "+name,pair?"地址和密钥会同时改用原生参数，请先核对原生设置。":"删除这个网页覆盖值，重新使用原生参数。",{confirm:"恢复"}))
				await update("save",{remove:pair?["RelayURL","RelayKey"]:[name]});
		})))):foot("当前没有网页覆盖项。"));
	// All inspection, including equality checks, happens inside the tunnel.
	const archive = makeHistory();
	let historyItems=[], historyError="", checking=false, sequence=0;
	const moment = t=>new Date(t).toLocaleString();
	const verified = () => historyItems.filter(x=>x.info.ok);
	const missing = () => !view.saved.length && (historyItems.length || historyError);
	function localCopy() {
		if(!view?.recovery.id)return false;
		try{return archive.read(localStorage,view.recovery.id).length>0;} catch{return true;}
	}
	function redrawProtection(){
		for (const id of ["hero","security","recovery"])renderOne(id);
	}
	function forgetCopy(id) {
		if(!id)return;
		++sequence; checking=false;
		try {
			archive.remove(localStorage,id);
			historyItems=[];historyError="";
		} catch {historyError="无法删除历史版本，请检查浏览器网站数据。";}
		redrawProtection();
	}
	async function checkCopies({save=false,download=false}={}) {
		const id=view?.recovery?.id, expected=view?.settingsVersion;
		if(!id)return;
		if(download && (hasDraft()||saving))return toast("请先保存或放弃草稿","bad");
		const ticket=++sequence;
		const live=()=>ticket===sequence&&view?.settingsVersion===expected&&view?.recovery.id===id;
		checking=true; historyError="";
		// Do not show stale equality or enable restore if a new inspection fails.
		historyItems=[];
		redrawProtection();
		try {
			let fresh;
			if((save || download) && view.saved.length){
				const result=await api("backup");
				if(!live())return;
				if(!result.ok)throw Error(result.error);
				fresh=result.box;
				const checked=await api("recover",{box:fresh});
				if(!live())return;
				if(!checked.ok||!checked.same)throw Error("加密文件未通过配置比对");
				if(download)downloadJson(fresh,"Siri-LLM-backup-"+checked.time+".json");
			}
			const inspected=[];
			for(const box of archive.read(localStorage,id)){
				const info=await api("recover",{box});
				if(!live())return;
				inspected.push({box,info});
			}
			historyItems=inspected;
			if(inspected.some(entry=>!entry.info.ok))throw Error("发现无法验证的版本，已暂停轮换");
			if(fresh && !inspected[0]?.info.same){
				archive.commit(localStorage,id,inspected,fresh);
				const first=archive.read(localStorage,id)[0];
				const info=await api("recover",{box:first});
				if(!live())return;
				if(!info.ok||!info.same)throw Error("写入后校验失败");
				historyItems=[{box:first,info},...inspected.filter(x=>!x.info.same)].slice(0,3);
			}
		} catch {
			if(live()){
				historyError="无法核验全部浏览器副本。请检查空间和恢复码，另存加密文件后再更新。";
				if(save||download)toast(historyError,"bad");
			}
		} finally {
			if(ticket===sequence){checking=false;if(view)redrawProtection();}
		}
	}
	const backupCopy = (download=false)=>checkCopies({save:true,download});
	async function restoreCopy(box) {
		if (hasDraft()||saving) return toast("请先保存或放弃草稿","bad");
		const first=view.settingsVersion;
		const info=await api("recover",{box});
		if (!info.ok) return toast(info.error,"bad");
		const detail=[moment(info.time),info.provider+SEP+info.model,
			...new Set([info.host,...info.routes].filter(Boolean)),
			"确认后替换网页设置与网页密钥，保留原生参数。仅恢复自己的备份。"].join("\n");
		if (!await ask("恢复 "+info.count+" 项设置",detail,{confirm:"确认恢复",danger:true}))return;
		if(view?.settingsVersion!==first)return toast("配置已变化，请重新确认","bad");
		await update("recover",{box,apply:true});
	}
	const securityCard=()=>{
		const n=view.native, count=view.saved.length, ok=verified(), current=ok.some(x=>x.info.same);
		const warning=n.unbound?"旧中转密钥缺少对应地址，已暂停使用。请在「模型」确认地址并重填或清除密钥。":
			historyError || (missing()?"未读到网页配置。请先查看下方历史版本，确认模型和地址后恢复。":
			checking?"正在核验加密副本…":
			count&&!current?"当前网页设置尚无已核验副本，请先备份。":
			current?"本浏览器已有匹配版本。升级前请另存加密文件和恢复码。":
			n.ready?"当前使用原生配置。请另行保存原生参数和密钥。":"先完成模型配置，并保管好密钥。");
		return card({title:"配置安全中心",action:linkButton("重新检查",async()=>{
			await reloadStatus();if(view)await checkCopies();
		})},list([
			staticRow("原生对话",!n.enabled?"已关闭":!n.ready?"配置不完整":n.same?"与当前模型一致":"已配置其他方案",n.ready?"good":""),
			staticRow("当前密钥",n.unbound?"待重新绑定":n.currentKey),
			staticRow("网页设置",count?count+" 项":"未读到记录"),
			staticRow("加密备份",checking?"核验中":historyError?"核验异常":current?"已核验 · 匹配当前配置":ok.length?"有其他版本":view.recovery.mode==="on"?"暂无副本":"未启用",historyError?"bad":current?"good":""),
			staticRow("最近备份",ok.length?moment(ok[0].info.time):"—"),
			staticRow("已验证版本",ok.length+" / 3")
		]),foot(warning),missing()&&ok.length?actionRow(button({text:"检查并恢复最近版本",primary:true,onclick:()=>restoreCopy(ok[0].box)})):null);
	};
	const nativeCard=()=>{
		const n=view.native;
		return card({title:"原生配置",hint:"网页设置缺失时使用。以下仅核对参数，不代表已联网验证。"},
			list([staticRow("默认服务",n.provider),staticRow("模型",n.model||"未填"),staticRow("服务主机",n.host||"未填"),
				staticRow("接口格式",n.format||"—"),staticRow("原生密钥",n.credential?"已填写":"未填写"),
				staticRow("读取异常时",n.fallback?"允许原生文字对话":"停止处理")]),
			h("details",{},h("summary",{class:"row"},"核对并迁移原生参数"),
				foot("在 Anywhere 原模块的 MITM 规则集参数中手动填写以下字段，保存后重新打开面板。密钥请从密码管理器填写。自定义服务商请使用加密备份。"),
				list(n.fields.map(f=>staticRow(f.name,!f.overridden?"使用原生":f.aligned?"与原生一致":"网页覆盖"))),
				foot("可将 FallbackOnError 设为 1，允许网页存储异常时单独使用原生对话配置。仅处理纯文字，请先核对服务地址。"),
				n.take.length?actionRow(button({text:"改用相同的原生参数",onclick:async()=>{
					if(await ask("移除相同的网页覆盖项",n.take.join("、")+"。保留其余设置和历史版本。",{confirm:"改用原生"}))await update("preferNative",{});
				}})):null));
	};
	const recoveryCard=()=>{
		const mode=view.recovery.mode, found=!!localCopy(), n=view.saved.length;
		const file=h("input",{type:"file",accept:"application/json,.json",hidden:true,onchange:async()=>{
			const f=file.files[0];file.value="";if(!f)return;
			if(f.size>1600000)return toast("备份文件过大","bad");
			try{await restoreCopy(JSON.parse(await f.text()));}catch{toast("无法读取加密文件","bad");}
		}});
		const code=h("textarea",{readonly:true,hidden:true,rows:3,"aria-label":"新恢复码",spellcheck:"false"});
		const generate=()=>{
			if (!code.value) code.value=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
			code.hidden=false;code.select();
		};
		return card({title:"加密备份与恢复",hint:"最多保留三个不同版本，包含网页填写的密钥、模型和开关。"},
			list([staticRow("网页覆盖项",n?n+" 项":"未读到记录"),
				staticRow("恢复码",mode==="on"?"已设置":mode==="invalid"?"格式不正确":"未设置"),
				mode==="on"&&staticRow("浏览器副本",found?"已找到":"未找到")]),
			!n?foot("升级后变空？先检查原模块、同名规则和旧备份。不要直接保存默认配置。"):null,
			mode==="on"?[
				file,actionRow(n?button({text:"下载加密备份",primary:true,onclick:()=>backupCopy(true)}):null,
					button({text:"从文件恢复",onclick:()=>file.click()})),
				list(historyItems.map(({box,info},index)=>row(
					grow(label(info.ok?info.provider+SEP+info.model:"此版本未通过校验"),
						foot(info.ok?moment(info.time)+(info.same?" · 当前配置":""):"请检查原恢复码和文件。")),
					info.ok && !checking ? linkButton("恢复版本 "+(index+1),()=>restoreCopy(box)):null,
					info.ok && !checking ? linkButton("下载",()=>downloadJson(box,"Siri-LLM-"+info.time+".json")):null
				))),
				found&&!checking?actionRow(linkButton("清除浏览器历史版本",async()=>{
					if(await ask("清除当前恢复码的全部历史版本","模块配置和已下载的文件保留。",{danger:true,confirm:"清除"}))forgetCopy(view.recovery.id);
				})):null,
				foot("每次保存后尝试在本浏览器保留密文。网站数据可能被清除，升级前请下载备份并单独保存恢复码。原生参数、方案和历史不在备份内。")
			]:[
				foot("已有备份时，请在 Anywhere 的原规则集参数 RecoveryKey 填回原恢复码，再重新打开面板。"),
				actionRow(button({text:"生成新恢复码",onclick:generate})),code,
				foot("首次使用请复制生成的 64 位随机码，单独保管并填入 RecoveryKey。重新打开面板后下载备份。不要使用 API 密钥。原生参数可能随客户端同步。")
			]);
	};
	function downloadJson(data,name){
		const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));
		const a=h("a",{href:url,download:name});document.body.append(a);a.click();a.remove();
		setTimeout(()=>URL.revokeObjectURL(url),30000);
	}
	async function exportFile(){
		const result=await api("export");
		if(!result.ok)return toast(result.error,"bad");
		downloadJson(result.data,"Siri-LLM-settings.json");
	}
	async function stage(action,payload){
		if(hasDraft()||saving)return toast("请先保存或放弃草稿","bad");
		const result=await api(action,payload);
		if(!result.ok)return toast(result.error,"bad");
		const changes=Object.entries(result.values).filter(([k,v])=>saved(k)!==v);
		if(!changes.length)return toast("与当前设置一致");
		const endpoints=changes.filter(([k])=>k.endsWith("URL")).map(([,v])=>v);
		if(!(await ask("导入 "+changes.length+" 项到草稿",["请只使用可信配置。保存前核对模型、提示词和请求地址。",...endpoints].join("\n"),{confirm:"载入"})))return;
		for(const [name,value] of changes)edit(name,value);
		go("models");toast("检查草稿后再保存");
	}
	const profileCard=()=>{
		const name=h("input",{type:"text",maxlength:32,placeholder:"新方案名","aria-label":"方案名称"});
		const file=h("input",{type:"file",accept:"application/json,.json",hidden:true,onchange:async()=>{
			const f=file.files[0];file.value="";if(!f)return;
			if(f.size>256000)return toast("文件超过 256 KB","bad");
			try{await stage("import",{data:JSON.parse(await f.text())});}catch{toast("无法读取 JSON","bad");}
		}});
		return card({title:"配置方案",hint:"最多 6 套，基于已保存配置。"},
			list([row(name,linkButton("保存方案",async()=>{
				const n=name.value.trim();if(!n)return toast("请输入方案名","bad");
				if(view.profiles.includes(n)&&!(await ask("覆盖同名方案",n,{confirm:"覆盖"})))return;
				await update("profile",{op:"save",name:n});
			})),...view.profiles.map(n=>row(grow(label(n)),linkButton("载入",()=>stage("profile",{name:n,op:"load"})),linkButton("删除",async()=>{
				if(await ask("删除方案",n,{confirm:"删除",danger:true}))await update("profile",{name:n,op:"delete"});
			})))]),file,
			actionRow(button({text:"导出 JSON",onclick:exportFile}),button({text:"导入 JSON",onclick:()=>file.click()})),
			foot("不含密钥、额外请求头、自定义请求体、敏感开关或复杂地址。保留提示词和普通服务地址，请妥善保管。导入仅合并非敏感字段。"));
	};

	const PAGES = [
		{ id: "overview", label: "概览", glyph: "home", cards: ["hero","recent","takeover","stats","history"] },
		{ id: "models", label: "模型", glyph: "cpu", cards: ["model","test","scenes","image"] },
		{ id: "prompts", label: "提示词", glyph: "text", cards: ["presets","dedicated","prompt:SystemPrompt", "prompt:ComposePrompt", "prompt:VisionPrompt"] },
		{ id: "features", label: "接管", glyph: "toggle", cards: ["intro","feature:chat","feature:compose","feature:vision","feature:account"] },
		{ id: "settings", label: "设置", glyph: "sliders", cards: ["security","recovery","native","diag","accountStatus","general","meter","profiles","sources","cleanup","look","maintenance","about"] },
	];

	const BUILDERS = {security:securityCard,native:nativeCard,recovery:recoveryCard,recent:recentCard,scenes:sceneCard,presets:presetCard,dedicated:dedicatedCard,diag:diagCard,accountStatus:accountStatusCard,meter:meterCard,profiles:profileCard,sources:originCard,cleanup:cleanupCard, hero: heroCard, stats: statsCard, takeover: takeoverCard, history: historyCard, model: modelCard, test: testCard, image: imageCard, intro: introCard, look: lookCard, general: generalCard, maintenance: maintenanceCard, about: aboutCard };

	/** 按 id 生成一张卡片 */
	const build = id => {
		if (id.startsWith("prompt:")) return promptCard(id.slice(7));
		if (id.startsWith("feature:")) return featureCard(view.features.find(item => item.id === id.slice(8)));
		return BUILDERS[id]();
	};

	const logo = () => (brandIcons ? picture(brandIcons, "logo") : h("span", { class: "logo" }, icon("bolt", 20)));

	/** 右上角的状态：没配好 / 接管项有关着的 / 运行中 */
	const statusPill = () => !chatOn()?{text:"对话交给千问",tone:""}:!view.config.ok?{text:"待配置",tone:"warn"}:{text:"Siri 对话已开启",tone:"good"};
	const headerKids = () => {
		const pill = statusPill();
		const page = PAGES.find(item => item.id === ui.page);
		return [
			h("div", { class: "brand" }, logo(), h("div", { class: "brand-text" }, h("p", { class: "app-name" }, "Siri-LLM Anywhere"), h("p", { class: "sub" }, ui.page==="overview"?"控制面板":page.label))),
			h("h1", { class: "page-title" }, page.label),
			h("span", { class: "pill " + pill.tone }, pill.text),
		];
	};

	const navKids = () => [
		h("div", { class: "side-brand" }, logo(), h("span", {}, "Siri 大模型")),
		...PAGES.map(item => h("button", { type: "button", class: "tab", "aria-current": item.id === ui.page ? "page" : null, onclick: () => go(item.id) }, h("span", { class: "ico" }, icon(item.glyph, 22)), h("span", { class: "tab-label" }, item.label))),
	];

	/** 应用壳的三个部分，和当前页面里每张卡片的容器 */
	const chrome = {};
	const slots = new Map();

	/** 重画整个应用壳和当前页面（保存、恢复这类会改变设置的操作之后用） */
	function renderAll() {
		chrome.header = h("header", { class: "appbar" });
		chrome.nav = h("nav", { class: "tabs", "aria-label": "页面" });
		chrome.page = h("div", { class: "page" });
		app.replaceChildren(h("div", { class: "shell" }, chrome.nav, h("main", { class: "main" }, chrome.header, chrome.page)));
		renderChrome();
		renderPage();
	}

	function renderChrome() {
		chrome.header.replaceChildren(...headerKids());
		chrome.nav.replaceChildren(...navKids());
	}

	/** 重画当前页面里的全部卡片（服务商这类会改变页面结构的选项变化时用） */
	function renderPage() {
		slots.clear();
		chrome.page.replaceChildren(
			...PAGES.find(item => item.id === ui.page).cards.flatMap(id => {
				const node = build(id);
				if (!node) return [];
				const slot = h("div", { class: "slot" }, node);
				slots.set(id, slot);
				return [slot];
			}),
		);
	}

	/** 只重画一张卡片（不打断别处正在输入的内容）；这张卡片不在当前页面、或者页面已经过期时什么也不做 */
	function renderOne(id) {
		if (view) slots.get(id)?.replaceChildren(build(id));
	}

	/** 换到另一个页面。草稿不受影响 */
	function go(id) {
		if(["overview","settings","features"].includes(id))reloadStatus();
		ui.page = id;
		renderChrome();
		renderPage();
		if (typeof window !== "undefined") window.scrollTo(0, 0);
	}

	// ---------- 保存栏、提示、过期 ----------

	document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"&&view)reloadStatus();});
	if(typeof window!=="undefined" && window.setInterval)window.setInterval(()=>{
		if(view && ui.page==="overview" && document.visibilityState==="visible" && !ui.testBusy && !saving && !hasDraft())reloadStatus();
	},15000);
	const countEl = h("span", { class: "count" });
	const saveButton = h("button", { type: "button", class: "btn primary small", onclick: () => save() }, "保存");
	const bar = h("div", { class: "savebar", role: "region", "aria-label": "未保存的修改" }, countEl, h("button", { type: "button", class: "btn small", onclick: () => discard() }, "放弃"), saveButton);
	const toastEl = h("div", { class: "toast", role: "status" });
	layer.append(bar, toastEl);

	function syncBar() {
		const count = Object.keys(draft).length;
		bar.classList.toggle("show", count > 0 && view !== null);
		countEl.textContent = count + " 项未保存";
		saveButton.disabled = saving;
	}

	function toast(message, tone) {
		toastEl.textContent = message;
		toastEl.className = "toast show " + (tone || "");
		clearTimeout(toastTimer);
		toastTimer = setTimeout(
			() => {
				toastEl.className = "toast";
			},
			tone === "bad" ? 6000 : 2200,
		);
	}

	/** 没有设置数据可以显示时（载入中、过期、连不上）整个页面换成一张说明 */
	function notice(title, message) {
		app.replaceChildren(h("main", { class: "notice" }, logo(), h("h1", {}, title), h("p", {}, message)));
	}

	function expire() {
		view = null;
		closeSheet();
		syncBar();
		notice("链接已过期", "回到 iOS 设置，点千问的「反馈与申诉」。\n会重新打开设置面板。");
	}

	async function save() {
		if(saving || !view)return;
		if (!view.saved.length && !await ask("没有读到原网页配置",localCopy() ?
			"发现浏览器副本。建议取消，前往「设置 → 配置安全中心」恢复。继续保存可能移除最早的版本。" :
			"首次使用可继续。若刷新后变空，请先取消，检查原模块、配置方案和备份。",{confirm:"继续保存"})) return;
		saving = true;
		syncBar();
		const snapshot={...draft};
		const result = await api("save", { set: snapshot });
		saving = false;
		if (!result.ok) {
			syncBar();
			return toast(result.error, "bad");
		}
		view = result;
		ui.revision=(ui.revision||0)+1;
		ui.savedResult=ui.testResult=ui.drawResult=null;
		for(const k of Object.keys(snapshot))if(snapshot[k]===draft[k])delete draft[k];
		ui.promptMode = {};
		renderAll();
		syncBar();
		toast(snapshot.EnableAccount==="1" ? "已保存，请重新进入系统设置里的千问页面" : "已保存");
		await backupCopy();
		if(view)refreshBalance();
	}

	function discard() {
		ui.revision=(ui.revision||0)+1;
		ui.testResult=ui.drawResult=null;
		draft = {};
		ui.promptMode = {};
		renderPage();
		syncBar();
	}

	// ---------- 操作 ----------

	/** 把接口返回的运行信息放进 view，并重画受影响的卡片（不动设置项，不打断正在输入的内容） */
	function applyRuntime(result) {
		if (result.settingsVersion!==view.settingsVersion) {
			toast("检测到存储变化，保留当前页面。请勿直接保存。","bad");
			return;
		}
		if(!hasDraft()&&!saving) Object.assign(view,result);
		else Object.assign(view, { host:result.host,week:result.week,cache:result.cache,capabilities:result.capabilities,status: result.status, config: result.config, stats: result.stats, history: result.history });
		for (const id of ["hero","recent","stats","takeover","history","diag","feature:account","accountStatus"]) renderOne(id);
		chrome.header.replaceChildren(...headerKids());
	}

	async function reloadStatus() {
		const initial=view,revision=ui.revision;
		const result = await api("state");
		if (result.ok && view && view===initial && revision===ui.revision && !saving) applyRuntime(result);
	}

	async function refreshBalance() {
		if (!view || !view.status.balanceSupported) return;
		ui.balanceBusy = true;
		renderOne("hero");
		const result = await api("balance");
		ui.balanceBusy = false;
		if (result.ok && view) {
			view.status.balance = result.balance;
			if (result.accountName) view.status.accountName = result.accountName;
		}
		if (view) {
			renderOne("hero");
			renderOne("stats");
			renderOne("feature:account");
			renderOne("accountStatus");
		}
	}

	async function runTest(savedOnly=false){
 if(ui.testBusy)return;
 const snapshot=savedOnly?{}:{...draft},revision=ui.revision,dirty=Object.keys(snapshot).length>0;
 ui.testBusy=true;ui.testResult=null;for(const id of ["hero","test","diag"])renderOne(id);
 const r=await api("test",{values:snapshot,prompt:savedOnly?"":ui.testText});
 ui.testBusy=false;
 if(!dirty&&revision===ui.revision&&view)ui.savedResult=r;
 if(!savedOnly&&revision===ui.revision)ui.testResult={...r,draft:dirty};
 for(const id of ["hero","test","diag"])renderOne(id);
 if(view)reloadStatus();
}
	async function runDraw() {
		ui.drawBusy = true;
		ui.drawResult = null;
		renderOne("image");
		const revision=ui.revision;
		const result=await api("draw", { values: {...draft}, prompt: ui.drawText });
		if(revision===ui.revision)ui.drawResult=result;
		ui.drawBusy = false;
		renderOne("image");
	}

	async function clearStats() {
		if (!(await ask("清除统计", "清除累计次数、请求记录、最近一次请求和测试结果？", { confirm: "清除" }))) return;
		ui.savedResult=null;
		const result = await api("clear-stats");
		if (!result.ok) return toast(result.error, "bad");
		ui.testResult = null;
		applyRuntime(result);
		toast("已清除");
	}

	async function resetAll() {
		if (!(await ask("恢复为" + source.name, "清掉面板设置并保留历史备份，" + source.reset + "？\n自定义服务商会保留。", { confirm: "恢复", danger: true }))) return;
		ui.savedResult=ui.testResult=ui.drawResult=null;
		const result = await api("reset");
		if (!result.ok) return toast(result.error, "bad");
		view = result;
		draft = {};
		ui.promptMode = {};
		renderAll();
		syncBar();
		await checkCopies();
		toast("已恢复");
	}

	// ---------- 弹层：选择模型、添加服务商 ----------

	function closeSheet() {
		ui.sheet = null;
		layer.querySelector(".sheet-mask")?.remove();
	}

	/** 从底部弹出一层（点遮罩或「取消」收起），返回放内容的容器 */
	function openSheet(title) {
		const body = h("div", { class: "sheet-body" });
		const mask = h(
			"div",
			{
				class: "mask bottom sheet-mask",
				onclick: event => {
					if (event.target === mask) closeSheet();
				},
			},
			h("div", { class: "sheet", role: "dialog", "aria-label": title }, h("div", { class: "sheet-head" }, h("strong", {}, title), linkButton("取消", closeSheet)), body),
		);
		layer.querySelector(".sheet-mask")?.remove();
		layer.append(mask);
		return body;
	}

	/**
	 * 向服务商取模型列表，弹出来让用户点选。
	 * 选对话模型时，名字看起来不是对话的（嵌入、语音、画图……）默认藏起来，列表最后有一行可以展开。
	 */
	async function pickModel(target) {
		const name = target === "image" ? "ImageModel" : modelName(provider());
		const sheet = { target, query: "", models: [], hidden: [], showAll: false };
		ui.sheet = sheet;
		const items = h("div", { class: "list boxed" });
		const search = h("input", {
			type: "search",
			class: "search",
			placeholder: "搜索",
			autocomplete: "off",
			autocapitalize: "off",
			autocorrect: "off",
			spellcheck: "false",
			oninput: () => {
				sheet.query = search.value;
				fill();
			},
		});
		const body = openSheet("选择模型");
		body.append(wait("正在向服务商获取模型列表……"));

		function fill() {
			const query = sheet.query.trim().toLowerCase();
			const pool = sheet.showAll ? [...sheet.models, ...sheet.hidden].sort() : sheet.models;
			const shown = pool.filter(id => id.toLowerCase().includes(query));
			const rows = shown.length
				? shown.slice(0, 200).map(id =>
						h(
							"button",
							{
								type: "button",
								class: "row pick",
								onclick: () => {
									edit(name, id);
									closeSheet();
									renderOne(target === "image" ? "image" : "model");
								},
							},
							id,
						),
					)
				: [h("div", { class: "row wait" }, pool.length || sheet.hidden.length ? "没有匹配的模型" : "服务商没有返回任何模型")];
			if (sheet.hidden.length && !sheet.showAll) {
				rows.push(
					h(
						"button",
						{
							type: "button",
							class: "row link-row",
							onclick: () => {
								sheet.showAll = true;
								fill();
							},
						},
						"显示另外 " + sheet.hidden.length + " 个（嵌入、语音、画图等）",
					),
				);
			}
			items.replaceChildren(...rows);
		}

		const result = await api("models", { values: draft, target });
		if (ui.sheet !== sheet) return;
		if (!result.ok) {
			body.replaceChildren(h("p", { class: "sheet-note bad" }, result.error));
			return;
		}
		sheet.models = result.models;
		sheet.hidden = result.hidden || [];
		body.replaceChildren(search, items);
		fill();
	}

	/** 添加服务商：弹出模板列表，点一个就照它新建一份自定义服务商（还只是草稿，点「保存」才写入） */
	function openTemplates() {
		ui.sheet = { target: "templates" };
		const body = openSheet("添加服务商");
		for (const group of ["通用", "常用服务", "本机"]) {
			body.append(
				h("p", { class: "group-title" }, group),
				h(
					"div",
					{ class: "list boxed" },
					view.templates
						.filter(item => item.group === group)
						.map(item =>
							h(
								"button",
								{ type: "button", class: "row tpl", onclick: () => addCustom(item) },
								grow(h("p", { class: "l1" }, item.name), h("p", { class: "l2" }, [item.name === formatInfo(item.format).label ? "" : formatInfo(item.format).label, item.note || item.url.replace(/^https?:\/\//, "")].filter(Boolean).join(SEP))),
								h("span", { class: "chev" }, icon("chevron", 16)),
							),
						),
				),
			);
		}
	}

	/** 照模板新建一份自定义服务商，并选用它；名字和已有的重复时加个序号 */
	function addCustom(template) {
		const ids = idsOf(val);
		closeSheet();
		if (ids.length >= view.limits.custom) return toast("最多添加 " + view.limits.custom + " 个自定义服务商。", "bad");
		let id = "";
		while (!id || ids.includes(id) || idsOf(saved).includes(id)) id = (Math.random().toString(36).slice(2) + "000000").slice(0, 6);
		const names = ids.map(other => val(fieldName(other, "Name")));
		let name = template.name;
		for (let number = 2; names.includes(name); number++) name = template.name + " " + number;
		edit("CustomIds", [...ids, id].join(","));
		edit(fieldName(id, "Name"), name);
		edit(fieldName(id, "Format"), template.format);
		if (template.url) edit(fieldName(id, "URL"), template.url);
		edit("Provider", "custom:" + id);
		renderPage();
	}

	/** 删除一份自定义服务商：先问一句；只是改草稿（把它从编号清单里去掉），点「保存」才真的删（它的设置、密钥由保存时一起清掉） */
	async function deleteCustom(id) {
		const name = customItem(id, val).label;
		if (!(await ask("删除服务商", "把「" + name + "」从列表里去掉？\n点「保存」后才真的删除，点「放弃」可以恢复。", { confirm: "删除", danger: true }))) return;
		for (const field of view.customFields) delete draft[fieldName(id, field)];
		edit("CustomIds", idsOf(val).filter(other => other !== id).join(","));
		for(const k of ["Think","Translate","Compose","Vision","Backup"])if(val(k+"Route")==="custom:"+id){edit(k+"Route","");if(k==="Backup")edit("AutoBackup","0");}
		if (val("Provider") === "custom:" + id) edit("Provider", view.providers[0].id);
		if (val("ImageProvider") === "custom:" + id) edit("ImageProvider", "");
		renderPage();
	}

	// ---------- 启动 ----------

	notice("正在载入", "稍等一下……");
	(async () => {
		const result = await api("state");
		if (!result.ok) {
			// 过期的提示已经由 api 画好了，只有还停在「载入中」才换成失败的原因
			if (view === null && app.querySelector("h1")?.textContent === "正在载入") notice("打不开", result.error || "加载失败。");
			return;
		}
		view = result;
		renderAll();
		syncBar();
		await checkCopies();
		if(view && !missing()) refreshBalance();
	})();
}
