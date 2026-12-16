// No browser globals or timers are required in the packet tunnel.
export const Storage = {
  getItem(key, fallback) {
    try { return JSON.parse(Anywhere.store.getString(key, ["SiriLLMSettings","days","profiles"].includes(key))) ?? fallback; }
    catch { return fallback; }
  },
  setItem(key, value) {
    Anywhere.store.set(key, Anywhere.codec.utf8.encode(JSON.stringify(value)), ["SiriLLMSettings","days","profiles"].includes(key));
    return true;
  },
  removeItem(key) { Anywhere.store.delete(key, ["SiriLLMSettings","days","profiles"].includes(key)); }
};

export async function fetch(request) {
  const {url, method, headers, body, timeout} = request;
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[^\s\\#]*)?$/i.test(url)) {
    throw new Error("仅允许 HTTPS 地址，请检查服务地址。");
  }
  // Never fetch arbitrary URLs supplied by a model. CDN access is opt-in.
  if (request["binary-mode"]) {
    const host = url.split("/")[2].toLowerCase();
    const settings=Anywhere.params.get("EnablePanel")==="0"?{}:Storage.getItem("SiriLLMSettings",{});
    if (!host || host !== (settings.ImageHost??Anywhere.params.get("ImageHost"))?.trim().toLowerCase())
      throw new Error("下载图片需要在 ImageHost 设置受信任的图片域名，或使用返回 base64 图片的接口。");
  }
  let res;
  try {
    res = await Anywhere.http.request({
      url, method, headers: Object.entries(headers || {}), ...(body != null ? {body} : {}),
      timeout: Math.min(30000, Math.max(1000, (timeout ?? 30) * 1000)),
      redirect: "manual", insecure: false
    });
  } catch (cause) {
    const code=/timeout|timed out|超时/i.test(String(cause))?"timeout":"network";
    throw Object.assign(new Error("网络请求失败或超时，请检查地址、代理及响应时间。"),{code});
  }
  const {status} = res;
  if (status < 200 || status >= 300) {
    // Do not reflect raw provider errors, which may echo credentials or prompts.
    let capability="";
    if([400,404,415,422].includes(status))try{
      const text=Anywhere.codec.utf8.decode(res.body.slice(0,4096));
      if(/tool|function|工具/i.test(text))capability="工具";
      else if(/image|vision|multimodal|multi-modal|图片/i.test(text))capability="图片";
    }catch{}
    const hint = ({401:"请检查密钥",403:"请检查权限",404:"请检查模型和地址",429:"请检查额度或稍后再试"})[status];
    throw Object.assign(new Error("HTTP " + status + " " + (capability ? "请检查模型是否支持"+capability : hint || "请检查接口格式、模型能力或服务状态")),{code:status});
  }
  const result = {status, ok:true, headers:Object.fromEntries(res.headers)};
  if (request["binary-mode"]) result.bodyBytes = res.body;
  else result.body = Anywhere.codec.utf8.decode(res.body);
  return result;
}
