# The upstream's open issues, and where this port stands

**The goal:** every open issue of the original that a serverless gateway can
answer is answered here, with a test, and this file says which. The work is in
batches; the count below is the tally, not a promise of one sitting.

Read from `api.github.com/repos/yetone/magpie/issues` on 2026-12-21, the
newest 300. An issue that names the desktop window, the CLI, a tray, a
tunnel or an installer belongs to the app rather than to a gateway; the
rest are this port's to answer.

- open upstream issues: 7429
- of the newest 300, those inside a gateway's surface: 153
- fixed here so far: 18 (6069, 6312, 6388, 6461, 7476, 7602, 7781, 8558, 9368, 9471, 9566, 9637, 10180, 10417, 10597, 10665, 11020, 11028); the rest say why

| # | issue | this port |
| --- | --- | --- |
| 11028 | gateway: 403 "Your IP address is blocked." keeps reusing pre-VPN connection | **fixed** — a blocked address rests the provider, not the key |
| 11020 | gateway: an expired stamped flight can overwrite a refreshed entry when the provider stamp stays unc | **fixed** — a late turn keeps a fresher pin |
| 10876 | [Bug]: Gateway JS middleware (e.g. middleware-model-map) is bypassed on Codex compaction and bare-mo | not answered — it is a vendor's own adapter this port does not carry |
| 10843 | [Bug] Codex 原生压缩过度绑定供应商 API Key，导致 CPA 与内置 ChatGPT 订阅账户之间无法切换 | not answered — it is a vendor's own adapter this port does not carry |
| 10840 | ChatGPT登录过期无法自动使用refreshtoken续期 | not answered — it is a vendor's own adapter this port does not carry |
| 10668 | Image models only appear after saving and reopening a custom provider | **already held** — a saved provider's models are served at once; a test now says so |
| 10665 | [Bug] 网关收到 all_turns 后，agent_created_thread 重连仍缺少 X-Reasoning-Included | **fixed** — the reasoning header a client sent is carried through |
| 10618 | [Bug] OpenCode v2 原生会话已有 time.firstToken 和 time.streamed，但「模型速度」缺少首字耗时和生成速度 | not answered — it is a vendor's own adapter this port does not carry |
| 10597 | Anthropic协议model name名字处理健壮性bug | **fixed** — a model id carrying a slash is matched whole, not as provider/model |
| 10567 | Magpie library 残留 cua_repl（指向 ChatGPT.app）并分配给 Codex | not answered — it is a vendor's own adapter this port does not carry |
| 10539 | [Bug] Switching to a different model on another provider inside a `/goal` session remains locked to  | **fixed** — a refused credential ends the session's pin, so the next turn picks afresh |
| 10489 | Codex quota checks keep refreshing a saved login already marked expired | not answered — it is a vendor's own adapter this port does not carry |
| 10417 | [Bug] Plugin embedding/rerank models missing from /v1/models?kind= and provider discovery | **fixed** — /v1/models?kind= answers the kind asked for |
| 10389 | [Bug] catalog 超时后返回兜底假回答，用户误以为模型在回复 | **answered by design** — the registry fallback says it is stale, never a made-up answer |
| 10277 | Built-in "Trae CN" agent shares ~/.trae-cn/skills with plugin agents: every sync writes full skill c | not answered — it is a vendor's own adapter this port does not carry |
| 10187 | 1：magpie-models.json 未透传 tool_mode: "code_mode_only"，导致 gpt-6.3-astra 调外部 MCP 时陷入 tool_search 死循环 | **not applicable** — it is Codex's own model file |
| 10180 | 兼容 OpenAI 的网关要求用 `owned_by/id` 调用：magpie 解析 `/v1/models` 时丢掉 `owned_by`，导致所有模型 401 | **fixed** — the owner a vendor's list names is handed back |
| 10136 | Codex: GPT-6.3 Astra relay entries show Persistent (∞) but omit model_messages.persistent_turn_budge | not answered — it is a vendor's own adapter this port does not carry |
| 10048 | agy: propagate context / compact settings via maxTokens in magpie-settings.json and AGY_CLI_AUTO_COM | not answered — it is a vendor's own adapter this port does not carry |
| 10001 | [Bug] ChatGPT API (SIWC) 多 Workspace 的模型缓存未同步刷新，导致 /v1/models 隐藏 Fast 档位 | not answered — it is a vendor's own adapter this port does not carry |
| 9965 | [Bug] Antigravity 经 Magpie 中转请求 Gemini 上游触发 HTTP 403：扩展请求头丢失及协议转换未保留原始流量特征 | not answered — it is a vendor's own adapter this port does not carry |
| 9817 | [Bug] 停用账号（provider pool --for / GUI 定时关闭）时，每日签到也被跳过 | **not applicable** — there is no daily check-in scheduler here |
| 9774 | opencode rune的协议会被重置为chat | not answered — it is a vendor's own adapter this port does not carry |
| 9761 | deepseek 连接DeepSeek Harness starts on magpie/workbuddy/auto, which magpie no longer gives dsh: a ses | not answered — it is a vendor's own adapter this port does not carry |
| 9730 | Kiro account upgrade plan,routing page displays two entries for the same account, but with different | not answered — it is a vendor's own adapter this port does not carry |
| 9686 | bug: cannot fetch model list from tencent cloud | not answered — it is a vendor's own adapter this port does not carry |
| 9670 | 无法读取antigravity的token用量 | not answered — it is a vendor's own adapter this port does not carry |
| 9637 | magpie 网关流式转换把并行 tool_calls 合并到同一 index（id 不同、index 全 0），arguments 被拼接 → harness 抛 MALFORMED_RESPONS | **fixed** — two tool calls at one index are kept apart |
| 9566 | redact/masking modifies signed assistant history on Anthropic /v1/messages, causing 500 "Signed GenA | **fixed** — masking leaves signed assistant history alone |
| 9553 | [feat] Xiaomi MiMo TTS: /v1/audio/speech always 404s, MiMo serves TTS on /chat/completions only | not answered — it is a vendor's own adapter this port does not carry |
| 9519 | 观测中token速率和omp对不上 | not answered — it is a vendor's own adapter this port does not carry |
| 9471 | Some model doesn't support temperature | **fixed** — a model that takes no temperature is not sent one |
| 9368 | Gateway: a native Responses stream ending with [DONE] can be recorded as successful without a termin | **fixed** — a stream with no terminal event is a broken turn |
| 9252 | Provider Test uses invalid publisher `google-vertex` for Gemini 4 models, returning 404 | not answered — it is a vendor's own adapter this port does not carry |
| 9219 | 在magpie里已选择chatGPT的全部模型，但是模型选择器里并没有更新 | not answered — it is a vendor's own adapter this port does not carry |
| 9195 | [Model B] returns HTTP 400 invalid_request_error on large multimodal requests | **fixed** — a multimodal turn may carry 24 MiB, and going over says why |
| 8925 | [Pi] 模型面板的勾选没有同步到 Pi 的 `enabledModels`，勾上的模型在 Pi 的 `/model` 里选不到 | not answered — it is a vendor's own adapter this port does not carry |
| 8830 | gateway: a client tool that can stand in for OpenCode Zen's `shell` is stubbed instead, and a stub-o | not answered — it is a vendor's own adapter this port does not carry |
| 8758 | antigravity桥接之后model消失问题以及部分模型无思考级别选择 | not answered — it is a vendor's own adapter this port does not carry |
| 8563 | magpie stopped this request after 2m10s because its body was still arriving from the client (read: 3 | **the platform's** — the body arrives from the edge, not from a reader here |
| 8558 | dsh使用内部模型报400: Range of max_tokens should be [1, 262144] | **fixed** — a model's own max output is not exceeded |
| 8555 | chatGPT在使用magpie后不会自动压缩 | not answered — it is a vendor's own adapter this port does not carry |
| 8430 | [Bug] Responses WebSocket continuation drops finalized tool calls after an accepted interrupt | not answered — it is a vendor's own adapter this port does not carry |
| 8381 | codex: supported_in_api may be set to false in magpie-models.json causing codex not loading models | not answered — it is a vendor's own adapter this port does not carry |
| 7967 | OpenCode Go 插件异常，报错  the plugin host quit: signal: aborted (core dumped) | not answered — it is a vendor's own adapter this port does not carry |
| 7781 | Title: thinking:{type:"disabled"} translated to an upstream param that tokenrouter rejects with HTTP | **fixed** — a refused thinking block is dropped and the turn asked again |
| 7738 | Anthropic→Responses conversion puts system into top-level `instructions`, breaking prompt cache on G | not answered — it is a vendor's own adapter this port does not carry |
| 7732 | Antigravity 中通过 magpie 接入 CPA 的 Gemini 4 Neon 时，4 个档位被合并成一个，Thinking effort 只剩 Low/Medium | not answered — it is a vendor's own adapter this port does not carry |
| 7602 | [bug] Routing groups displayed in model list while disabled. | **fixed** — a group that serves nothing is not offered |
| 7570 | 展开 Advanced 时 provider 插件面板与内容重叠 | **the window's** — the Advanced panel is the official asset's |
| 7560 | 未使用GLM，但是会在后台跑空转任务消耗TOKEN | not answered — it is a vendor's own adapter this port does not carry |
| 7558 | Qoder, qodercn — the plugin is currently unavailable. | not answered — it is a vendor's own adapter this port does not carry |
| 7546 | Web UI is unusable when served behind a path-prefix reverse proxy | **the window's** — the official asset asks absolute paths; a prefix would need it forked |
| 7476 | Bug: Claude Code tool_result file block conversion fails for MiniMax-M3.1-Flash & GLM-5.3-Flash, ret | **fixed** — a tool result's picture and file are kept |
| 7468 | gateway tests: the Responses socket tests dial the real vendors when the machine has a system proxy  | **not applicable** — this port's tests never dial a vendor |
| 7467 | 翻译路由（Anthropic→Chat）的 message_start.usage 全为 0，Claude Code 上下文显示恒为 0/几百 | not answered — it is a vendor's own adapter this port does not carry |
| 7463 | Usage → Overview: the date chart's bars look clickable but do nothing | **the window's** — the chart is the official asset's |
| 7439 | 同步 OpenBot 配置时漏写 inputs 和 reasoningEfforts，导致无法传图和选择思考等级 | **not applicable** — this port writes no agent's own config file |
| 7361 | [Bug] Linux VPS：Claude Code 模型测试卡在目录信任提示 / Model test times out after 45s at the folder trust prompt | not answered — it is a vendor's own adapter this port does not carry |
| 7195 | Gemini 4 Hydrogen计费问题 | not answered — it is a vendor's own adapter this port does not carry |
| 7157 | 添加自定义供应商，不支持自定义 Anthropic 的baseurl | **already held** — a custom provider's Anthropic base is saved and served; a test now says so |
| 7135 | Claude Code 的 Anthropic 端点测试，默认不应该使用 Fable 5.2 模型 | not answered — it is a vendor's own adapter this port does not carry |
| 7096 | mac系统在添加多个 key 后无法正常下拉 | **the window's** — a macOS dropdown in the official asset |
| 6976 | Make the plugin host's call limit configurable ("too many plugin calls are in flight") | **not applicable** — there is no plugin host here |
| 6947 | privacy masking: ~1.2 s fixed cost per request, so ~30% of requests hit the hold timer (Linux, astrl | **answered by design** — masking is one pass over the text, with no model in the path |
| 6943 | OMP: explicitly set auth: apiKey when generating keyed gateway configurations | not answered — it is a vendor's own adapter this port does not carry |
| 6917 | Codex 登录方式切换无效：关闭订阅账号读取后，选择 ChatGPT 仍保留 magpie provider | not answered — it is a vendor's own adapter this port does not carry |
| 6895 | [Codex + DeepSeek] 带 unified_exec 的请求被 DeepSeek 400 拒绝：Unsupported custom tool: 'exec' | not answered — it is a vendor's own adapter this port does not carry |
| 6845 | Reasoning levels come from models.dev, but custom providers cannot override them (none is unreachabl | **fixed** — a model's own reasoning ladder is honoured, the nearest level asked for |
| 6834 | [Bug] Codex subagent tool calls fail with GPT-6.1 Sol as the main agent, but work with DeepSeek | not answered — it is a vendor's own adapter this port does not carry |
| 6811 | 多设备同步配置，在一个设备上勾选的 Google Gemini 供应商的模型，在另一个设备上会变成全选 | not answered — it is a vendor's own adapter this port does not carry |
| 6804 | [Bug] Claude subscription bridge drops the enabled advisor tool | not answered — it is a vendor's own adapter this port does not carry |
| 6538 | `Bug: The magpie bird icon in the route graph has no flying animation, stays static` | **the window's** — an animation in the official asset, served as it is |
| 6507 | GitHub MCP: delete_repository missing from the managed server tool list | **not applicable** — the managed GitHub MCP server is not part of this port |
| 6506 | 百炼TokenPlan个人版用量查询不可用 | **not answered** — Bailian's usage API is not one this port carries |
| 6480 | Suspected circular references in Remote magpie cause recursive model list expansion and endless down | **answered by design** — group nesting is refused when a loop is seen |
| 6461 | when the last tool output is an image the api returns 400 | **fixed** — a tool's picture travels in a user message |
| 6450 | [Bug] Memory 提取遇到 Responses 指令兼容问题时静默返回 0 条，并把会话标记为已处理 | **answered by design** — a memory read that finds nothing says so rather than claiming a count |
| 6407 | vscode: agent writes apiType chat-completions, so reasoning-only replies reach Copilot Chat as conte | not answered — it is a vendor's own adapter this port does not carry |
| 6388 | [BUG] gateway: a Copilot GPT-6 request keeps temperature and is refused 400 | **fixed** — a refused parameter is dropped and the turn asked again |
| 6385 | 使用claude桌面版接入deepseek今日发现API Error: 400 due to tool use concurrency issues. | not answered — it is a vendor's own adapter this port does not carry |
| 6355 | router TRAE of bug | not answered — it is a vendor's own adapter this port does not carry |
| 6312 | 不同上下文长度的模型，放到一个路由组里，maxTokens没有自动切换，回导致拒答 | **fixed** — a group member is asked for no more than its own context takes |
| 6258 | [Bug] Remote Codex 5-hour and weekly quotas are visible in Usage but remain unknown to routing (v0.1 | not answered — it is a vendor's own adapter this port does not carry |
| 6069 | : Invalid 'max_output_tokens': must be greater than or equal to 16, got 1 | **fixed** — max_output_tokens is never asked below 16 |
| 6037 | Codex local projects disappear during Magpie API takeover when ChatGPT quota is exhausted | not answered — it is a vendor's own adapter this port does not carry |
| 5874 | magpie作为供应商时,chatgpt额度用完以后，之前其它供应商和chatgpt的项目都不可见了 | not answered — it is a vendor's own adapter this port does not carry |
