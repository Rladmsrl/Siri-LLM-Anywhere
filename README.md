# Siri-LLM Anywhere

在 iPhone 上用自己的模型回答 Siri 交给千问的问题。Anywhere 在本机转换请求和回复，模型调用走你配置的服务。无需部署面板服务器。

基于 [baby 的 Siri-LLM 1.6.2](https://github.com/githubdulong/Script/tree/0269e9de4ee4ccc120a6fe1585b68e760e9c0c45/BabyBackup/siri-llm) 移植。非官方项目，与 Apple、千问及 Anywhere 团队无隶属关系。

**v0.2.0-beta.1 公开测试版** · iPhone 已验证前置样例的固定文字回包。本版通过了模拟接口和浏览器测试，真实模型、面板、续聊和多媒体功能仍需真机验证。需要 iOS 已有千问集成，且能通过 Siri「问千问」。普通 Siri 系统指令不受影响。

## 从 v0.1.0 升级

**已经订阅本仓库 main 的用户，请在 Anywhere 里直接刷新原订阅，保留原来的条目。** 模块在「模块」里刷新，独立规则集在「MITM」里刷新。更新后重新打开面板，先核对服务地址和模型，再点「测试已保存配置」。测试会使用已保存的密钥并可能产生费用。

本版保留了原 MITM 规则集名称、参数名和网页设置存储键。按 [Anywhere 模块更新规则](https://github.com/NodePassProject/Anywhere/blob/main/Documentations/Module.md#subscriptions)和 [MITM 存储机制](https://github.com/NodePassProject/Anywhere/blob/main/Documentations/MITM.md)，原地刷新预计可沿用已有设置和 API 密钥。已用模拟数据验证兼容性，仍请先单独保管好密钥。

- 删除规则集会清除对应数据。重新导入、另建订阅或在模块与独立规则集之间切换，均无法保证自动迁移。只在确认新版可用后再处理停用的旧条目。
- 本地文件和固定版本链接不会自动跟随 main 更新。面板导出的 JSON 不含 API 密钥。

## 1. 首次安装

先停用旧的 Siri-Check 和同域名重写。确认已启用 Anywhere 的 MITM 并信任自己生成的根证书。需要支持脚本、参数、持久化存储和 AES-GCM 的版本。只选一种安装方式。

**推荐用模块。** 在 Anywhere → 模块 → 更多（···）→ 订阅模块，粘贴下面一行。启用模块及其内的 MITM 规则集。

```text
https://raw.githubusercontent.com/Rladmsrl/Siri-LLM-Anywhere/main/Siri-LLM.amod
```

**也可用独立规则集。** 在 Anywhere → MITM → 更多（···）→ 订阅规则集，粘贴下面一行并启用。

```text
https://raw.githubusercontent.com/Rladmsrl/Siri-LLM-Anywhere/main/Siri-LLM.amrs
```

以上订阅跟随 main，可能包含测试版。也可以下载 [v0.2.0-beta.1 发布包](https://github.com/Rladmsrl/Siri-LLM-Anywhere/releases/tag/v0.2.0-beta.1)，在 iPhone「文件」里解压，按下面的步骤手动安装。

- 推荐在 Anywhere → 模块 → 更多（···）→ 导入模块，选择 Siri-LLM.amod，启用模块和其中的 MITM 规则集。模块附带五家服务商的 API 域名分流规则，请按需分配策略并检查是否影响其他应用。
- 已有自己的分流配置时，可改用 Anywhere → MITM → 更多（···）→ 导入规则集，选择 Siri-LLM.amrs。它包含同一套重写和面板。
- 选择器中文件变灰时，请在对应入口选择已解压、下载到本地的文件，确认后缀没有多出 .txt。更新前单独保管原配置与密钥，建议保留停用的旧版方便回退。

## 2. 配置模型

1. 打开 iPhone **设置 → 千问 → 反馈与申诉**。也可在已启用规则的设备上用 Safari 手动输入 `https://oauth2-open.qianwen.com/siri-llm/`。这个地址依靠本机重写。如果看不到 **Siri-LLM Anywhere** 的概览、模型、提示词、接管、设置五个页签，请立即退出，不要在原站输入密钥。
2. 点「模型」。选官方服务时填写该服务的开发者 API Key 和账号实际可用的模型 ID。网页订阅与 API 额度分开。内置模型名来自上游，无法保证账号有权限。
3. 用自己的中转时选「中转」。例如地址填 `https://example.com/v1`（换成你自己的 HTTPS 地址），模型填服务商提供的 ID，按需填写密钥。OpenAI 对应 `/chat/completions`，OpenAI Responses 对应 `/responses`，Claude 对应 `/messages`。不要把密钥放在 URL 中。换地址时同步清除或重新填写密钥。
4. 点「发送测试」，看到模型的实际回答后点 **保存**。测试会使用未保存的草稿，可能产生 API 费用。点「概览 → 测试已保存配置」可复查已保存的配置。
5. 说「嘿 Siri，问千问，用一句话解释彩虹」，再追问「换成小朋友能听懂的说法」。在面板的「最近请求」核对记录。如果仍听到固定测试语，请停用旧版 Siri-Check。

网页只覆盖改过的字段，优先于 Anywhere 规则集参数。面板打不开也可以在规则集参数里选择 Provider，例如 relay，再填 RelayURL、RelayModel、RelayKey 和 RelayFormat。面板「设置」可以恢复规则集参数，自定义服务商要单独删除。面板会话有效期 30 分钟，刷新或打开新面板会替换旧会话。

## 测试版使用说明

- 概览分别显示已保存配置、连接测试和最近一次 Siri 请求。页面可见且无未保存修改时每 15 秒刷新状态，返回前台也刷新。刷新状态不会发起模型测试。
- 在「模型」分别设置写作、视觉、翻译和深度思考的服务商与模型。先配好各服务商，再选回默认服务商。翻译与推理用「翻译……」「深度思考……」触发。
- 语音切换默认关闭。开启后试「问千问，用 GPT 解释彩虹」，或用「切换到 Gemini」指定本段会话的服务商。「切换到默认」恢复默认服务商。切换模型后重新开始上下文。
- 备用服务需手动启用。未指定语音服务且未配置绘图的纯文字对话，遇到限流或部分服务器错误可尝试一次备用服务。仅发送当轮文字和相应系统提示词，可能重复计费。超时切换另行开启。
- 通用提示词提供五种预设。当前服务商和模型的专属提示词优先，清空后恢复通用设置。写作和识图各自独立。
- 设置页支持本地方案、导入导出、清理缓存和查看参数来源。导出保留普通地址和提示词，排除密钥、额外请求头、自定义请求体、复杂地址及敏感开关。请自行检查文本中有无私密信息。仅导入可信文件，检查草稿后保存。
- 七日汇总默认关闭。单价按美元每百万 Token 填写，仅对返回完整用量的默认模型请求估算费用。未计入绘图和缓存差价，实际扣费请查看服务商账单。
- 原生参数 EnablePanel 设为 0 时关闭面板并忽略网页配置，先确认原生参数已填。重新开启后网页配置仍保留。

## 功能与限制

| 功能 | 使用方式 |
| --- | --- |
| 文字问答和续聊 | 默认开启。支持 OpenAI、Claude、Gemini、DeepSeek、Grok、中转和面板自定义服务商。上一轮文字按会话号在内存中复用，10 分钟无新回答后过期，最多 3 段会话。 |
| 写作工具与视觉智能 | 默认关闭。在「接管」中按需开启。撰写使用独立提示词，视觉智能需要支持图片的模型。用户照片不写入续聊缓存。 |
| 画图 | 默认关闭。在「模型」里选择绘图服务及模型，对话模型需支持工具调用。优先要求服务返回 base64 图片。若只返回 URL，需在 Anywhere 参数 ImageHost 指定可信图片主机名，不带协议和路径。只保留最近一张生成图，原图上限 720,000 字节，10 分钟后不再提供。 |
| 账号名显示 | 默认关闭，可在「接管」中开启。余额查询仅适用于支持的服务商。 |
| 网络 | 由 Anywhere 分流，要求 HTTPS，不跟随重定向。单次请求空闲超时最多 30 秒，长推理和绘图可能超时。脚本拿到完整回答后一次返回。 |

## 隐私和排错

- 三个 MITM 主机分别为 `prod-yabuli.qianwen.com`（会话）、`oauth2-open.qianwen.com`（面板和可选账号信息）和 `yabuli-sh-prod.oss-cn-shanghai.aliyuncs.com`（本地生成图的取图路径）。只在自己的设备使用。关闭模块或规则集可恢复原有千问入口。
- 开启接管后，输入、相关上下文和所选功能需要的图片会发送给配置的模型服务。脚本不复制千问的 Cookie 和授权头到模型请求。关闭接管、请求无法解析、超出客户端限制或重写未生效时，原请求可能继续交给千问。不要用敏感数据测试。
- 面板通过本机 MITM 提供，与千问站点共用浏览器来源。面板接口使用短期会话密钥和 AES-GCM，不能防范不可信的脚本、同源页面或被控制的设备。网页配置使用 Anywhere.store 的磁盘存储，未使用系统钥匙串。原生参数可能跟随客户端同步。只使用可信脚本、独立限额密钥，不要分享含密钥的配置、日志或截图。
- 面板无法打开时，检查四条脚本规则是否存在，确认 MITM 信任、模块及规则集开关，重连隧道，用 Safari 重新打开。若走 HTTP/3，请检查 Anywhere 的 QUIC 策略。面板失效时先刷新，旧标签页会失效。
- HTTP 401 检查密钥，403 检查权限，404 检查接口格式与模型，429 检查额度。超时可换更快的模型、减少输出，或确认代理分流。

## 本地构建

使用 Node.js 22 或更高版本。两个文件由同一套脚本生成，包含可解码的 JavaScript、许可和参数定义。

```sh
npm ci
npm test
npm run dev
```

`npm test` 先构建，再从两种成品中解码并执行脚本。测试使用模拟 Anywhere 接口，覆盖网页保存、会话过期和重放、服务商协议、续聊、绘图及异常路径。预览地址为 `http://127.0.0.1:5191/`，仅用模拟数据，勿填真实密钥。单独构建使用 `npm run build`。

## 致谢与许可

保留原作者 baby (Yu9191) 的 [MIT 许可证](LICENSE) 和 [来源说明](NOTICE)。感谢 githubdulong 的备份维护、Rabbit-Spec 的上游贡献及 [Anywhere](https://github.com/NodePassProject/Anywhere) 团队。移植重写了运行时、参数、存储、面板通信和构建层，未打包 Anywhere 客户端或上游代理工具依赖。参考 [MITM 脚本接口](https://github.com/NodePassProject/Anywhere/blob/main/Documentations/MITM.md) 和 [模块规范](https://github.com/NodePassProject/Anywhere/blob/main/Documentations/Module.md)。
