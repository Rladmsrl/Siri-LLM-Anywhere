import {parseArgument, resolveConfig} from "./config.mjs";
import {PROVIDERS} from "./providers.mjs";
import {isEnabled} from "./features.mjs";
import {hostOf} from "./routing.mjs";
import {normalizeRelayURL} from "./urls.mjs";

export function nativeArgs() {
  const values = parseArgument(Anywhere.params.all());
  delete values.RecoveryKey;
  return values;
}

export function normalizeFlags(args) {
  if (args.ImageProvider === "off") args.ImageProvider = "";
  for (const key of ["EnableAccount","EnableVision","EnableCompose"]) if (args[key] !== "1") args[key] = "0";
  return args;
}

export function orphanKey(saved) {
  return !!saved.RelayKey && !saved.RelayURL;
}

// A relay credential and its endpoint travel together. Native credentials may
// only be inherited for a matching endpoint, including the URL path.
export function effectiveArgs(base, saved) {
  const args = {...base,...saved};
  if (orphanKey(saved)) {
    args.RelayKey = "";
    args.RelayURL = "";
  } else if (Object.hasOwn(saved,"RelayURL") && !Object.hasOwn(saved,"RelayKey") &&
      normalizeRelayURL(saved.RelayURL) !== normalizeRelayURL(base.RelayURL || "")) {
    args.RelayKey = "";
  }
  return normalizeFlags(args);
}

export function nativeReport(saved, args) {
  const defaults = normalizeFlags(nativeArgs());
  const cfg = resolveConfig(defaults), live = resolveConfig(args);
  const enabled = isEnabled(defaults,"chat");
  const ready = !!(enabled && cfg.ok && hostOf(cfg));
  const keyName = PROVIDERS[live.provider]?.arg;
  const same = !!(ready && live.ok && cfg.provider === live.provider && cfg.model === live.model &&
    cfg.baseURL === live.baseURL && cfg.format === live.format && cfg.key === live.key);
  const defaultsList = ["Provider", "EnableChat","EnableCompose","EnableVision","EnableAccount"];
  if (keyName) defaultsList.push(keyName+"Key",keyName+"Model");
  if (live.provider==="relay") defaultsList.push("RelayURL","RelayFormat");
  // Only remove redundant overrides. Never drop a lone URL or key from a pair.
  const matching = defaultsList.filter(name => Object.hasOwn(saved,name) && saved[name]===defaults[name]);
  const take = same ? matching.filter(k => !["RelayURL","RelayKey"].includes(k) ||
    ["RelayURL","RelayKey"].every(n => !Object.hasOwn(saved,n) || matching.includes(n))) : [];
  return {
    ready, same, enabled, provider:cfg.label||"未配置", host:hostOf(cfg), model:cfg.model||"",
    format:cfg.format||"", credential:!!cfg.key, fallback:defaults.FallbackOnError==="1",
    currentKey:live.key ? (Object.hasOwn(saved,keyName+"Key") || !keyName ? "网页" : "原生") : "未设置",
    unbound:orphanKey(saved), take,
    fields:defaultsList.map(name=>({name,overridden:Object.hasOwn(saved,name),
      aligned: !Object.hasOwn(saved,name) || matching.includes(name)}))
  };
}
