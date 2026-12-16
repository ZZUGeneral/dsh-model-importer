# dsh-model-importer

在 DeepSeek Harness 的 **设置 → 模型** 页加入一个图形化向导：连接第三方平台，勾选要用的模型，一次写入当前 profile；平台上了新模型时，还能**直接为已有提供商刷新模型列表**，不必重新走一遍配置。目前支持 **阿里百炼（DashScope）**、**硅基流动（SiliconFlow）**、**腾讯云 TokenHub**、**火山引擎方舟（Volcano Ark）**，均为 OpenAI 兼容协议。

## 它做了什么

向导在 `settings.models.footer` 槽位渲染一张卡片，卡上有两个入口：**开始导入**（新增提供商）和 **更新已有提供商**（给已有路由补模型）。点开后分两步：

1. **连接平台** — 先选平台，再选计费方式（决定 Base URL 与 Key 类型）、粘贴 API Key、确认提供商 ID 与显示名称：

   **阿里百炼**（四种计费方式）：

   | 计费方式 | Provider ID | Base URL | API Key | Key 获取页 |
   | --- | --- | --- | --- | --- |
   | 按量计费 | `bailian` | `https://dashscope.aliyuncs.com/compatible-mode/v1`，填了 Workspace ID 则用 `https://{ws}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` | 普通 `sk-` Key | 控制台 API-KEY 页 |
   | Coding Plan | `bailian-coding` | `https://coding.dashscope.aliyuncs.com/v1` | `sk-sp-` 开头 | Coding Plan 订阅页 |
   | Token Plan 个人版 | `bailian-tpp` | `https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` | `sk-sp-` 开头 | Token Plan 个人版页 |
   | Token Plan 团队版 | `bailian-tp` | 同上 | 团队版专属 Key | 订阅总览页 |

   **硅基流动**：

   | 计费方式 | Provider ID | Base URL | Key 获取页 |
   | --- | --- | --- | --- |
   | 按量计费 | `siliconflow` | `https://api.siliconflow.cn/v1` | [cloud.siliconflow.cn/account/ak](https://cloud.siliconflow.cn/account/ak) |

   **腾讯云 TokenHub**：

   | 计费方式 | Provider ID | Base URL | API Key | Key 获取页 |
   | --- | --- | --- | --- | --- |
   | 按量计费 | `tokenhub` | `https://tokenhub.tencentmaas.com/v1` | 普通 Key | [tokenhub/apikey](https://console.cloud.tencent.com/tokenhub/apikey) |
   | Token Plan 套餐 | `tokenhub-plan` | `https://tokenhub.tencentmaas.com/plan/v3` | `sk-tp-` 开头 | [tokenhub/tokenplan](https://console.cloud.tencent.com/tokenhub/tokenplan) |

   **火山引擎方舟**：

   | 计费方式 | Provider ID | Base URL | Key 获取页 |
   | --- | --- | --- | --- |
   | 按量计费 | `ark` | `https://ark.cn-beijing.volces.com/api/v3` | [方舟 API Key 页](https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey) |
   | Coding Plan | `ark-coding` | `https://ark.cn-beijing.volces.com/api/coding/v3` | 同上 |

   Provider ID 默认取表中值，已存在时自动加 `-2`、`-3` 后缀；Base URL 仍可手改。**API Key 字段右侧有「去控制台获取 API Key ↗」链接**，按当前平台与计费方式跳到对应的控制台页面，点击后在系统浏览器打开。若手填的 Provider ID 与某个已有路由重名，第一次点保存只会把按钮点亮为确认态并提示，再点一次才会覆盖，避免误触。
2. **挑选模型** — 调 `llm.discoverModels` 向该接入点拉取模型列表（`GET {baseURL}/models`），可搜索、可按「仅对话模型」过滤、可全选；接口没返回列表时可以手动逐行填写模型 ID。**腾讯云 Token Plan 套餐**的 `/plan/v3/models` 需要套餐 Key 鉴权，向导会先尝试实时拉取；接口不可用或返回为空时，自动回落到内置的官方套餐模型清单（以控制台实际为准）并给出提示，清单优先从远端目录拉取，失败时用包内 `presets/models.json` 兜底。拉取结果旁会显示本次列表的获取时间，方便判断是否需要重新拉取。

   **高级选项**（默认折叠）可统一设置上下文窗口、最大输出，以及**推理强度**（`reasoning`，默认不写入；选了才会随模型一起保存）。

保存时：

- API Key 写入本机凭据库，引用名为 `<ROUTE>_API_KEY`（如 `BAILIAN_2_API_KEY`，与模型页自身的派生规则一致），配置文件里**不存明文**；
- 其余字段通过 `settings.mutate` 的路径操作写到 `llm-pi-ai` 命名空间的 `providers.<route>`：`displayName`、`api`、`baseURL`、`apiKeyEnv`、`models[]`；
- 写入带 `revision` 校验，遇到 `settings/conflict` 会重新读取后自动重试（最多 3 次）。

保存后关闭向导，卡片上给出「已添加 N 个模型」的提示，几秒后自动消失；重新打开设置页即可在提供商列表里看到新路由。向导打开期间按 `Esc` 关闭，`Tab` 焦点始终留在面板内，关闭后焦点回到触发按钮。

## 更新已有提供商

平台新增了模型、想给现有路由补上时，点卡片上的 **更新已有提供商**：

1. **选择提供商** — 列出 `llm-pi-ai` 命名空间下已有的全部路由（本向导创建的已知平台排在前面），选一个即可。Base URL 只读展示，更新不会改动它；
2. **拉取模型** — 请求带上路由 ID，Host 会自动使用该提供商**已保存的 API Key**，通常无需重新粘贴；想换 Key 时在输入框里粘贴，保存时会一并更新凭据。拉取结果里，已有模型标「已有」、未添加的标「新增」并默认勾选；「只选新增」一键只留未添加的；勾选「同步刷新已有模型的容量」会把已保存的模型也纳入刷新，用本次拉取的值覆盖它们的 `contextWindow` / `maxTokens` / 输入模态，其余字段原样保留。Token Plan 这类列表接口可能不可用的套餐，拉取失败或为空时同样回落到内置清单；
3. **保存更新** — 只改 `providers.<route>.models` 一处：保留全部已有模型、追加新勾选的、按需刷新容量，提供商的名称、地址、协议等其余配置原样不动；写入同样带 `revision` 校验与冲突重试（重试时会重新读取该路由，避免覆盖别人的并发修改）。

「新增模型」与「先导入再删旧路由重配」等效，但不动凭据、不重写配置，也不会让模型列表中途消失。

## 安装

**从 npm 安装**（已发布，[npmjs.com/package/dsh-model-importer](https://www.npmjs.com/package/dsh-model-importer)）：

```sh
dsh plugin --profile desktop add dsh-model-importer
```

或在设置 → 插件页的搜索框里填 `dsh-model-importer`。

**从本地目录安装**：设置 → 插件 → 安装本地插件，指向本目录；或让 Agent 用 `plugin_manager` 的 `install_bundle` 安装（`target` 传本目录的绝对路径）。插件管理器会：

1. 在 profile（`~/.dsh/profiles/desktop`）里以 `link:` 依赖这份源码；
2. 把 `dsh-model-importer` 追加进 `package.json` 的 `dsh.profile.bundles`；
3. 热装载 Host 半边的 cordis 条目（0.2.2-rc.3 上状态为 `applied`，无需重启）。

装好后**刷新页面**（⌘R），再打开 设置 → 模型，页面底部会出现「导入第三方平台模型」卡片。

手动方式（等价于插件管理器做的事）：

```bash
cd ~/.dsh/profiles/desktop
pnpm add link:/path/to/dsh-model-importer
# 再把 "dsh-model-importer" 追加进 package.json 的 dsh.profile.bundles
```

手动改完需要重启 DeepSeek Harness 并刷新页面。

## 分享

打包成 `.tgz` 发给别人、发到 npm、或收录进插件市场，步骤见 [PUBLISH.md](PUBLISH.md)。

## 文章

- [给 DSH 写了个插件：三步把阿里百炼的模型导进设置页](docs/blog/juejin-dsh-model-importer.md)（掘金稿，含真机截图与实现拆解）

## 卸载

```bash
dsh plugin remove dsh-model-importer
```

已写入的提供商配置和凭据不会自动删除；在 设置 → 模型 里删除该提供商即可。

## 结构

```
package.json        # dsh.bundle.patch + dsh.client（platform: web）
cordis.patch.yml    # 向 composition 插入 id: model-importer 的条目
index.js            # Host 半边：空实现，向导全部在客户端
client.js           # 卡片 + 向导（原生 React 元素 + 作用域样式，只 require react）
presets/models.json # 列表接口不可用的套餐的内置模型清单（实时拉取失败时的兜底）
test/               # jsdom + React 的向导交互测试（npm test）
locale/zh.json      # 插件列表里的标题与描述
locale/en.json
icon.svg
```

客户端只从模块表取 `react`，其余能力（`remote.settings`、`remote.credentials`、`remote.llm`、`slots`、`locale`）都通过 cordis 注入获得，因此不依赖任何 UI 基础组件包的内部 API。

## 已知限制

- 提供商 ID 写入后不可改名（与模型页一致）；重复保存同一个 ID 会覆盖它的同名配置，向导会提前提示并要求点两次确认。想补模型用「更新已有提供商」，不必整个覆盖。
- 目前内置四个平台（百炼 / 硅基流动 / TokenHub / 方舟）；新增平台只需在 `client.js` 的 `PLATFORMS` 里补一项（`id`、`labelKey`、`hintKey`、`plans[]`），每个 plan 给 `id`、`api`、`baseURL`、各 locale 键，可选 `workspaceTemplate` 或 `presetModels`（接口无 `/models` 列表时的内置清单）。带 `presetModels` 的 plan 同时把清单放进 `presets/models.json`，客户端会先尝试远端目录，失败再读包内文件。
- 平台没有返回容量时，模型按「高级设置」里的默认上下文窗口 / 最大输出写入（默认 131072 / 8192 token）。
- 模型列表固定在弹窗内滚动（占屏幕高度的一半左右，约 12–15 行），上百个模型时用搜索框或「全选当前结果」配合过滤更快。
