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
- fixed here so far: 20 (10180, 10665, 10597, 6069, 6388, 6461, 7476, 7602, 7781, 8558, 9368, 9471, 9566, 9637, 10417, 11019, 11020, 11023, 11028, and the empty-reply failover)

| # | issue | this port |
| --- | --- | --- |
| 11034 | [Bug] Tunnel access hides the gateway key settings it requires | the desktop app's: no window, tray, CLI or installer here |
| 11032 | [Feature Request] CLI: Scope `magpie library` subcommand help to the selected command | the desktop app's: no window, tray, CLI or installer here |
| 11031 | [Feature Request] CLI: Use a consistent agent order across sections of `magpie library` | the desktop app's: no window, tray, CLI or installer here |
| 11030 | [Feature Request] CLI: Look up and compare Library skill assignments by name | the desktop app's: no window, tray, CLI or installer here |
| 11029 | provider: CLI refresh leaves the running gateway's plugin model cache stale | the desktop app's: no window, tray, CLI or installer here |
| 11028 | gateway: 403 "Your IP address is blocked." keeps reusing pre-VPN connection | **fixed** — a blocked address rests the provider, not the key for a day |
| 11026 | [Feature Request] CLI: Show agent IDs alongside display names in `magpie agents` and `magpie ls` | the desktop app's: no window, tray, CLI or installer here |
| 11025 | GitHub sync: fixed 16 MiB parts always fail on a slow uplink (GitHub returns 401 after ~60 s), and magpie repo | open — in this port's surface, not yet answered |
| 11024 | [Bug] Codex V2: seals-enabled Responses plugin still gets a local 400 when the first spawn precedes stream EOF | open — in this port's surface, not yet answered |
| 11023 | provider: stream=only is ignored by Gemini model probes (Test models / provider test still send :generateConte | **fixed** — a stream-only relay is tested with a streamed turn |
| 11020 | gateway: an expired stamped flight can overwrite a refreshed entry when the provider stamp stays unchanged | open — in this port's surface, not yet answered |
| 11019 | emptyAccounts never applies to a group of same-model providers with one account each: an empty reply walks eve | **fixed** — an empty answer walks to the group's next member |
| 11018 | CodeAssist-only plugin providers still have Test models disabled despite the translated probe fix | open — in this port's surface, not yet answered |
| 11017 | qoder: tell Qoder the working window (Long conversations), not the model's full context, so its own compaction | the desktop app's: no window, tray, CLI or installer here |
| 11013 | bug(agent): dangling agent-default-model / applied.json pointer when a model is removed from list (with propos | open — in this port's surface, not yet answered |
| 11009 | sessions: 删除 OpenCode 2（Rune 2.6.6）会话报 "opencode session delete: Error: Session not found"（删的时候用的是 PATH 上的 Ope | the desktop app's: no window, tray, CLI or installer here |
| 11008 | [feat] Custom OpenAI-compatible TTS discovery via /v1/models modalities + Fish Audio (/compat/v1 & s3-pro-free | open — in this port's surface, not yet answered |
| 11007 | gui tests: gateway-model-chip-height (webkit zh 420px) measures the image chips before they are drawn | open — in this port's surface, not yet answered |
| 11006 | gui tests: gateway-key-usage-hide 'Hide usage leaves the keys' usage lines off' (webkit zh-TW 360) counts a fe | open — in this port's surface, not yet answered |
| 11005 | gui tests: gateway-key-account-groups 'account groups are made in their editor' (chromium 440 en) types the na | open — in this port's surface, not yet answered |
| 11004 | gui tests: usage-model-price webkit de red at origin/main 256c0183ed on mote (Preis festlegen… detached while  | open — in this port's surface, not yet answered |
| 11003 | gui tests: model-headers webkit 420px × click times out under load on mote (ep-b's header below the Model sett | open — in this port's surface, not yet answered |
| 11002 | agent: Windows Store Codex app Access is denied in storeCodexVersion strips audio from magpie-models.json | the desktop app's: no window, tray, CLI or installer here |
| 11000 | [Feature] Persistent per-provider and per-model request body rewrite rules in the gateway | open — in this port's surface, not yet answered |
| 10992 | Agent support: AutoClaw (Zhipu zwork desktop 2.6) — switch models from the Agents page | the desktop app's: no window, tray, CLI or installer here |
| 10990 | [Feature Request] 支持按上游账号或 API Key 设置每秒请求数上限（QPS），与 RPM 同时生效 | open — in this port's surface, not yet answered |
| 10986 | [Linux/Wayland] Dual-GPU (NVIDIA RTX 4070 + AMD iGPU) laptop: main window occasionally opens blank (white bloc | the desktop app's: no window, tray, CLI or installer here |
| 10984 | Forward the agent's session ID to custom Anthropic providers (or document the ${sessionId} header workaround) | open — in this port's surface, not yet answered |
| 10973 | Show Skydive usage per ChatGPT account and support switching between sessions | open — in this port's surface, not yet answered |
| 10971 | usage: deduplicate synced non-reported calls (session logs and imported/exported logs) across computers (follo | open — in this port's surface, not yet answered |
| 10970 | davsync: allow 1-minute auto-sync interval and <1m usageEvery when AutoEvery=1 (follow-up to #10960) | open — in this port's surface, not yet answered |
| 10953 | Codex Desktop hides gpt-6.3-astra through Magpie Codex subscription proxy | the desktop app's: no window, tray, CLI or installer here |
| 10949 | [Feedback/Bug] 默认「额度优先」的自动路由组把我的反代渠道和第三方 API Key/账号静默混用，请求被来回切走；请取消或默认关闭 | open — in this port's surface, not yet answered |
| 10944 | imgmask: Vision subtests get CRImageReaderError 1 during a full suite on a busy Mac | the desktop app's: no window, tray, CLI or installer here |
| 10939 | An account's or key's proxy line has no Test, unlike a provider's Custom proxy | open — in this port's surface, not yet answered |
| 10937 | Codex on magpie's ChatGPT accounts: x-codex-safety-buffering headers dropped, and other gaps 8eea034987 named | open — in this port's surface, not yet answered |
| 10936 | tray: show requests in progress on Windows' and Linux's tray icon too | the desktop app's: no window, tray, CLI or installer here |
| 10933 | dsh: allow scoping model/MCP injection to selected profiles (don't pollute headless/standalone profiles like c | open — in this port's surface, not yet answered |
| 10925 | [Feature] Other computers: show heartbeat-backed Remote magpie liveness, version and public config/model finge | open — in this port's surface, not yet answered |
| 10922 | [Feature] Add redacted route_id decision lookup and a `magpie doctor` gateway self-check | open — in this port's surface, not yet answered |
| 10921 | [Bug/Feature] Tighten /v1/magpie/usage & CLI observability contract (400 on invalid window params, agent/key c | the desktop app's: no window, tray, CLI or installer here |
| 10920 | [Feature] Surface asked_effort != effort silent rewrites in usage/API/UI and add optional fail-fast mode | open — in this port's surface, not yet answered |
| 10911 | gateway: a Codex subagent moved on /v1/responses still has its stream events name magpie's model | open — in this port's surface, not yet answered |
| 10908 | [Feature] 支持为每个 Agent 自定义多个本地会话扫描目录，用于 Token 用量统计 | open — in this port's surface, not yet answered |
| 10907 | GUI: show a NewAPI relay key's read group ratio (CLI only since v0.1.6932) | the desktop app's: no window, tray, CLI or installer here |
| 10905 | gateway: writeVendorErrorFrom builds the fallback providerError up front on every vendor error | open — in this port's surface, not yet answered |
| 10903 | MCP router: TRAE CN and Antigravity app may ask for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when  | open — in this port's surface, not yet answered |
| 10902 | MCP router: Grok app may ask for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn't na | open — in this port's surface, not yet answered |
| 10901 | MCP router: Ante likely asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn't na | open — in this port's surface, not yet answered |
| 10900 | MCP router: Devin CLI likely asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn | the desktop app's: no window, tray, CLI or installer here |
| 10899 | MCP router: Kiro CLI likely asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn' | the desktop app's: no window, tray, CLI or installer here |
| 10898 | MCP router: Grok Build likely asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY does | open — in this port's surface, not yet answered |
| 10897 | MCP router: Z Code (before 4.x) asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY do | open — in this port's surface, not yet answered |
| 10896 | MCP router: oi asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn't name 127.0. | open — in this port's surface, not yet answered |
| 10895 | MCP router: Kigi asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn't name 127. | open — in this port's surface, not yet answered |
| 10894 | MCP router: DeepTutor asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn't name | open — in this port's surface, not yet answered |
| 10893 | MCP router: Kimi CLI (Python, before Kimi Code 2.x) asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PR | the desktop app's: no window, tray, CLI or installer here |
| 10892 | MCP router: Zed asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn't name 127.0 | open — in this port's surface, not yet answered |
| 10891 | MCP router: Goose asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn't name 127 | open — in this port's surface, not yet answered |
| 10890 | MCP router: OpenClaw asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn't name  | open — in this port's surface, not yet answered |
| 10889 | MCP router: omp asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn't name 127.0 | open — in this port's surface, not yet answered |
| 10888 | MCP router: Pi asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn't name 127.0. | open — in this port's surface, not yet answered |
| 10887 | MCP router: Qwen Code asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn't name | open — in this port's surface, not yet answered |
| 10886 | MCP router: Gemini CLI asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn't nam | the desktop app's: no window, tray, CLI or installer here |
| 10885 | MCP router: Claude Code asks for the router at 127.0.0.1 through HTTP_PROXY/ALL_PROXY when NO_PROXY doesn't na | open — in this port's surface, not yet answered |
| 10883 | library: split the MCP servers and Skills router sub-pages by concern (router / gateway / usage / masking) | open — in this port's surface, not yet answered |
| 10881 | [Feature] Include request_user_input_async in Magpie-generated Codex model catalogs | open — in this port's surface, not yet answered |
| 10880 | Sessions and Usage miss headless omp runs saved with --session-dir | open — in this port's surface, not yet answered |
| 10878 | codex/gpt-6.3-astra: capability metadata advertises ultra/persistent, but Responses returns effective effort ' | open — in this port's surface, not yet answered |
| 10877 | macOS 26: silent EHOSTUNREACH to LAN remote-magpie after auto-update (Local Network privacy desync) | the desktop app's: no window, tray, CLI or installer here |
| 10876 | [Bug]: Gateway JS middleware (e.g. middleware-model-map) is bypassed on Codex compaction and bare-model passth | open — in this port's surface, not yet answered |
| 10875 | CLI: provider spend-cap has no custom monthly reset flags | the desktop app's: no window, tray, CLI or installer here |
| 10872 | [Bug] gateway(Responses): `input_image` data-URI is corrupted during translation — base64 off-by-one (length ≡ | open — in this port's surface, not yet answered |
| 10869 | gui tests: github-token 'chromium zh' red under load: a goto cuts off the page's scrollends.js import, counted | open — in this port's surface, not yet answered |
| 10868 | 多 Key 下，当前 Key 的模型列表未知时，「全选可用模型」会直接勾选供应商的全部候选模型 | open — in this port's surface, not yet answered |
| 10865 | Agents › Other computers: group remote callers by Gateway Key name, and put away stale read-only callers | open — in this port's surface, not yet answered |
| 10863 | agent: TestDshRoundWithoutDshBuildsNoCatalog red on Windows CI (52 allocations, bar 50) | the desktop app's: no window, tray, CLI or installer here |
| 10853 | Infinitary integration: align models.json with v0.8.20-alpha.235 (infinitary block, cacheRetention, remote URL | open — in this port's surface, not yet answered |
| 10847 | Redaction masks PI-Desktop delegation model keys (custom/<provider>/<model>) via CJK 密钥 rule, breaking Task su | the desktop app's: no window, tray, CLI or installer here |
| 10846 | [Bug] Agents → Codex omits native Desktop models when models_cache.json is stale (proposed patch) | the desktop app's: no window, tray, CLI or installer here |
| 10843 | [Bug] Codex 原生压缩过度绑定供应商 API Key，导致 CPA 与内置 ChatGPT 订阅账户之间无法切换 | open — in this port's surface, not yet answered |
| 10840 | ChatGPT登录过期无法自动使用refreshtoken续期 | open — in this port's surface, not yet answered |
| 10838 | Sessions: let agent plugins provide local transcripts and usage history | open — in this port's surface, not yet answered |
| 10837 | install.sh replaces an installed Linux desktop app with the no-GUI build when WebKitGTK is missing | the desktop app's: no window, tray, CLI or installer here |
| 10832 | Routing groups: make System One classifier selection explicit for smart routing | open — in this port's surface, not yet answered |
| 10823 | [Feature] Offer separate request-activity and model-usage statistics | open — in this port's surface, not yet answered |
| 10816 | 功能建议：将无界面网关的任务完成提醒转发到远程 Windows 桌面版 | the desktop app's: no window, tray, CLI or installer here |
| 10813 | gui tests: WebKit's click on Plugins' Installed segment never returns (plugin-page-disclosure, plugin-panels ' | the desktop app's: no window, tray, CLI or installer here |
| 10805 | gui tests: filter-ime, group-smart-create and routing-groups-page WebKit clicks time out at 5s under load on m | open — in this port's surface, not yet answered |
| 10798 | [Bug] 未安装 Copilot CLI 且已隐藏 VS Code / Copilot (JetBrains) 后，资源库仍显示 GitHub Copilot 且无法在「批量管理」中隐藏 | the desktop app's: no window, tray, CLI or installer here |
| 10793 | User-configured Max Output is not applied when the client omits max_output_tokens | open — in this port's surface, not yet answered |
| 10784 | Usage Overview: option to aggregate MODELS rows by model across accounts | open — in this port's surface, not yet answered |
| 10782 | [Feature] Let a plugin choose the default name of its tools MCP server (patch ready) | open — in this port's surface, not yet answered |
| 10780 | OpenChamber's bundled OpenCode 2 isn't detected as OpenCode 2: magpie writes OpenCode 1's provider.magpie besi | open — in this port's surface, not yet answered |
| 10776 | [Bug] Windows：WebView2 运行中进程退出触发 webviewmend 自恢复（reload / remakeWindow）时，整进程静默闪退 | the desktop app's: no window, tray, CLI or installer here |
| 10774 | Optional floating live request panel for the desktop app | the desktop app's: no window, tray, CLI or installer here |
| 10765 | Usage: scan & aggregate local sessions from Kettu multi-profile agent directories (~/.kettu/agents/*) (branch  | open — in this port's surface, not yet answered |
| 10757 | [Bug] Gemini Transcribe sometimes merges words separated by exactly one second | open — in this port's surface, not yet answered |
| 10753 | Feature: Curated Kling AI Dual-Region Remote MCP (Global & China) in Magpie Library / Gateway | open — in this port's surface, not yet answered |
| 10748 | gateway: TestSignersNotedOnce counts another goroutine's allocation in a whole-package run (1 allocation, want | open — in this port's surface, not yet answered |
| 10745 | Windows: internal/pii RulePack tests fail — copySelf writes extensionless launcher (exec.LookPath needs .exe) | the desktop app's: no window, tray, CLI or installer here |
| 10742 | feat(vercel): 将 Vercel Token Pass 改为百分比展示，并补充 5 小时窗口额度与重置时间 | open — in this port's surface, not yet answered |
| 10741 | codex: stale ~/.codex/models_cache.json overwrites live ChatGPT account efforts in catalog.Decorate, dropping  | open — in this port's surface, not yet answered |
| 10740 | routing: a stalled member with several keys waits FirstToken once per key before the next member | open — in this port's surface, not yet answered |
| 10739 | gui tests: plugin-kernel (Providers never shows after a broken Gateway page) and model-picker-only (agentcompa | open — in this port's surface, not yet answered |
| 10738 | [feat] 整合中国站百炼与千问，按 Key 选套餐或按量，统一查看额度和余额 | open — in this port's surface, not yet answered |
| 10737 | [Bug] provider.ModelUnserved regex false-matches 400 invalid_parameter_value and blacklists healthy accounts f | open — in this port's surface, not yet answered |
| 10736 | llama.cpp: Anthropic Messages route does not turn template thinking off | open — in this port's surface, not yet answered |
| 10735 | routing: over a wallpaper, the group editor's Save bar takes the editor's see-through --ged-bg, not wallOpaque | open — in this port's surface, not yet answered |
| 10734 | gui tests: routing-group-plans red in WebKit under load at origin/main a83b0e6530: the filtered card is a new  | open — in this port's surface, not yet answered |
| 10728 | [Bug] A truncated tool continuation repeats the original gateway question | open — in this port's surface, not yet answered |
| 10727 | [Bug] Gateway transcripts show overlapping requests in completion order | open — in this port's surface, not yet answered |
| 10726 | [Bug] Copilot Gemini drops tool parameters referenced by root unions | open — in this port's surface, not yet answered |
| 10725 | [Bug] Copilot Gemini tool shaping panics on shared array-valued property types | open — in this port's surface, not yet answered |
| 10724 | gui tests: routing-signed-out 'webkit en 1100px' red under load: an aborted /api/groups/saved read 'due to acc | open — in this port's surface, not yet answered |
| 10722 | [Bug] Year in review can omit the top model when cache tokens are excluded | open — in this port's surface, not yet answered |
| 10720 | [Bug] Truncated Copilot Interactions JSON produces a successful Gemini reply | open — in this port's surface, not yet answered |
| 10719 | [Bug] Non-streaming Interactions responses round large function arguments | open — in this port's surface, not yet answered |
| 10718 | [Bug] Discover drops cached plugins when GitHub returns incomplete search results | open — in this port's surface, not yet answered |
| 10717 | [Feature Request] Library: Unified CLI Tool Management (资源库新增 CLI 工具统一管理) | the desktop app's: no window, tray, CLI or installer here |
| 10716 | Usage: agy's gemini-4-neon-high served as gemini-4-neon-control reads as a swap | open — in this port's surface, not yet answered |
| 10715 | Usage: the Antigravity app's own calls carry no Requested model (agy's do now) | open — in this port's surface, not yet answered |
| 10712 | gui tests: plugin-page-icon-tone red at origin/main bd07177ee6, "plugin-glance shows on the dark sidebar: 7.8% | open — in this port's surface, not yet answered |
| 10709 | gui tests: 8 provider editor files red at origin/main 576a4c592b (provider-typed, provider-proxy, provider-pic | open — in this port's surface, not yet answered |
| 10707 | gui tests: endpoint-price-rate's WebKit open click on the Router row times out at 5s on origin/main cbf9abe1a6 | open — in this port's surface, not yet answered |
| 10706 | gui tests: fallback-own-models red in every case at origin/main fc57da1799: '.editor .fallback input' finds th | open — in this port's surface, not yet answered |
| 10705 | Make `distillReplyLimit` configurable (Dreaming merges are cut at 4096 tokens and fail with empty replies on r | open — in this port's surface, not yet answered |
| 10702 | [Bug] Gateway 对 gemini-helium 发送 thinkingBudget，Gemini 原生协议下推理档位丢失 | open — in this port's surface, not yet answered |
| 10701 | plugins: let a plugin tool read the calling agent's Library skills (name, description, SKILL.md) — for a searc | open — in this port's surface, not yet answered |
| 10700 | Insights › Masking: show the localized privacyRules category on each plugin hit | open — in this port's surface, not yet answered |
| 10699 | Add per-model buffered SSE and optional complete-text replies for Vertex AI Chat | open — in this port's surface, not yet answered |
| 10698 | cli: expose provider affinity, sink, and maxConcurrency in CLI and display routing/concurrency in provider sho | the desktop app's: no window, tray, CLI or installer here |
| 10697 | routing: use live in-flight lane count as a tie-breaker in rotate/fast/usage/pace | open — in this port's surface, not yet answered |
| 10696 | usage: a Step Plan key with no StepFun balance shows a ¥0.00 used-up card beside its plan | open — in this port's surface, not yet answered |
| 10695 | GUI routing-open-names red on main: webkit 420px 'a heading's Switch off asks how long' (menu box past 700) | open — in this port's surface, not yet answered |
| 10694 | gui tests: usage-model-speed 'the model speed ranking' red in WebKit at origin/main 9eaea0bcc9 on mica | open — in this port's surface, not yet answered |
| 10693 | gui tests: routing-advanced webkit red under load: the click on WorkBuddy AI's row passes its 5s after it is p | open — in this port's surface, not yet answered |
| 10692 | gui tests: editor-hints 'Routing groups' settings are their names' red at 420 ja/de at origin/main 9eaea0bcc9: | open — in this port's surface, not yet answered |
| 10691 | gui tests: i18n-keys 'a plugin's words are its own' red at origin/main 9eaea0bcc9: app.css says the redact plu | open — in this port's surface, not yet answered |
| 10686 | TestCodexDaemonRestartRoute: fake codex can't run on HQ (Operation not permitted) with Go's temp on an externa | open — in this port's surface, not yet answered |
| 10685 | TestAgentUninstallRoute: red when the temp folder's path has a space (expects the npm prefix unquoted) | the desktop app's: no window, tray, CLI or installer here |
| 10683 | gui tests: usage-24h 'webkit en' red under load: an aborted /api/groups/saved read 'due to access control chec | open — in this port's surface, not yet answered |
| 10681 | gui tests: masking-records WebKit clicks on rows, facets and values time out at 8s on mica under load (en 640, | open — in this port's surface, not yet answered |
| 10680 | gui tests: ledger-in-uncached WebKit red at origin/main 1b08870280: Settings › Usage's Advanced summary is out | open — in this port's surface, not yet answered |
| 10679 | redact: an order id or trace id shaped like a bank card or ID card number is masked | open — in this port's surface, not yet answered |
| 10677 | gui tests: provider-search 'a Chat-only relay has the row once it has an Anthropic URL' red in WebKit under a  | open — in this port's surface, not yet answered |
| 10676 | gui tests: provider-resolve 'Connect to box under Advanced' red in WebKit at origin/main 9a3a1f8917 on mote: F | open — in this port's surface, not yet answered |
| 10675 | gui tests: lan-docker: "webkit zh 420: MAGPIE_PUBLIC_URL at a private address…" red alone on macOS: the top he | the desktop app's: no window, tray, CLI or installer here |
| 10674 | gui tests: provider-offfor 'switch on its row asks how long' red under load in Chromium at origin/main 9a3a1f8 | open — in this port's surface, not yet answered |
| 10673 | gui tests: provider-new-models 'webkit en' red under load: an aborted /api/lanes read 'due to access control c | open — in this port's surface, not yet answered |
| 10671 | gui tests: routing-live-calm red in both engines at origin/main f165e7fd71: attributes written with nothing co | open — in this port's surface, not yet answered |
| 10669 | gui: Compaction help text still says a compacted conversation stays on one account (ChatGPT, since v0.1.6687) | open — in this port's surface, not yet answered |
| 10668 | Image models only appear after saving and reopening a custom provider | open — in this port's surface, not yet answered |
| 10666 | chat page: a round's usage keeps message_start's estimate when message_delta counts the prompt | open — in this port's surface, not yet answered |
| 10664 | gui tests: provider-discovery 'webkit: ignored configurations stay quiet' red under load: an aborted /api/grou | open — in this port's surface, not yet answered |
| 10661 | settings: a save answers in seconds with many providers, settings.json read again per model right after the wr | open — in this port's surface, not yet answered |
| 10658 | gui tests: thin-bar-device-rows WebKit 'at 1x' reads 0 painted rows for Routing's account bar under load on mo | open — in this port's surface, not yet answered |
| 10657 | gui tests: agent-models-by-maker and agent-models-own red in WebKit under load on mica (action timeouts on the | open — in this port's surface, not yet answered |
| 10655 | gui tests: quota-trend-days 'webkit de' red under load: an aborted /api/usage read 'due to access control chec | open — in this port's surface, not yet answered |
| 10653 | plugin: a provider refresh run from another process isn't seen by the running app's in-memory list | open — in this port's surface, not yet answered |
| 10652 | TestMaskShortValueRealReaders/Vision: a 16px placeholder read short on macOS CI | the desktop app's: no window, tray, CLI or installer here |
| 10651 | gui tests: plugin-button-shape red in every subtest at origin/main 640d1a4928 (the Kiro row's primary button n | open — in this port's surface, not yet answered |
| 10650 | gui tests: plugins-more-discover (webkit) counts a navigation-cancelled /api/groups/saved fetch as a page erro | open — in this port's surface, not yet answered |
| 10649 | gui tests: plugin-discover-end loses the pressed kind before measuring (red on main b665e10e76, both engines) | open — in this port's surface, not yet answered |
| 10648 | gui tests: usage-sort WebKit 420px red at origin/main 28f4e93ea0 (the keys list's order pick times out) | open — in this port's surface, not yet answered |
| 10647 | 自动签到：同 provider 多账号同秒批量只有第一笔入账（LobsterAI），希望支持按账号随机错峰 + 到账复查 | open — in this port's surface, not yet answered |
| 10646 | gui tests: usage-price-sheet-layout WebKit case red under load at origin/main 28f4e93ea0 (element not attached | open — in this port's surface, not yet answered |
| 10645 | gui tests: routing-rule-model-order red at origin/main 28f4e93ea0, every 390px case ('a click or drag moved th | open — in this port's surface, not yet answered |
| 10644 | gui test: provider-many-keys-proxy is red on main: 20+ .segs in the editor with 300 keys, though the proxy lin | open — in this port's surface, not yet answered |
| 10642 | gateway: /v1/models?format=antigravity 固定截断到 32 条，靠后的 provider 整段静默丢失 | open — in this port's surface, not yet answered |
| 10641 | Rule packs: follow-ups from #10262 (hold-back wording, English error line, null plugins list, watch cost) | open — in this port's surface, not yet answered |
| 10640 | opencode-go: OpenCode Responses WS 每轮仍整包重发（previous output mismatch，之后 changed request fields max_output_token | open — in this port's surface, not yet answered |
| 10639 | Codex hosted by Orca has very low prompt-cache hit rate through third-party Responses relays | open — in this port's surface, not yet answered |
| 10638 | TestGroupMemberBoundToItsProvider/-codex-fails: the off OpenAI provider asked once in a full gateway run | open — in this port's surface, not yet answered |
| 10635 | Show the most capable models first in the model picker | open — in this port's surface, not yet answered |
| 10634 | gui: TestEveryRouteIsNamedForTheCLI red on main since 5668145f17 (GET /api/agents/cli/running) | the desktop app's: no window, tray, CLI or installer here |
| 10632 | gui tests: routing-bottom-still webkit fold case red under load, a cancelled trace poll logged 'due to access  | open — in this port's surface, not yet answered |
| 10630 | gui tests: routing-group-save-hide 'webkit de 390' red once on mica, cause not found (failure text lost) | open — in this port's surface, not yet answered |
| 10627 | Routing: an account kept for when the others run out is still picked on new sessions | open — in this port's surface, not yet answered |
| 10624 | WSL: a pnpm-installed agent CLI is not recognised (shim is a script, not a link) | the desktop app's: no window, tray, CLI or installer here |
| 10622 | gui: with a short Providers list, the Add sheet's search sits right under the list's search | open — in this port's surface, not yet answered |
| 10620 | [Performance] OpenCode 2：修改一条消息后，Sessions 和 Usage 会重新聚合未变化会话的消息 | open — in this port's surface, not yet answered |
| 10619 | Agent plugins: declare per-role model and effort pickers like omp's roles | open — in this port's surface, not yet answered |
| 10618 | [Bug] OpenCode v2 原生会话已有 time.firstToken 和 time.streamed，但「模型速度」缺少首字耗时和生成速度 | open — in this port's surface, not yet answered |
| 10617 | [Bug] ChatGPT 周额度提前重置后，供应商页同时显示「已用 0%」和上个周期的「429 额度用尽」 | open — in this port's surface, not yet answered |
| 10616 | redact: Flyway 迁移文件名被误判脱敏，叠加 redactShape 导致 Coding Agent 误判文件损坏并自动开 PR 改名 | open — in this port's surface, not yet answered |
| 10615 | [Bug] Codex → OpenCode Go 自动压缩超限，Responses 转发将同一段 reasoning 摘要同时写入 summary 和 content | open — in this port's surface, not yet answered |
| 10611 | [Bug] Codex lists every Magpie skill twice on Windows: ~/.codex/skills copy + ~/.agents/skills mirror are both | the desktop app's: no window, tray, CLI or installer here |
| 10606 | plugins: group native program warnings for multi-platform packages | open — in this port's surface, not yet answered |
| 10604 | [Bug] Models remapped via modelIDs appear duplicated (both own ID and listed ID) in providers.json and model l | open — in this port's surface, not yet answered |
| 10603 | provider: bill China Token Plan DeepSeek models at DeepSeek's peak and off-peak rates | open — in this port's surface, not yet answered |
| 10600 | [Feature] Per-model-family compactAt rules (integer token thresholds) across Claude Code, Codex, T3 Code, and  | open — in this port's surface, not yet answered |
| 10599 | [Bug] T3 Code: providerInstances.magpie hardcodes ANTHROPIC_BASE_URL to :3425 and bypasses billion-context (bi | open — in this port's surface, not yet answered |
