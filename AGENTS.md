# AGENTS.md — paseo-kanban

给 AI coding agent 的项目规则与上下文。改动前请先读完本文件；涉及插件 API 细节时，优先查「参考依赖」列出的 paseo 源仓库文件，不要凭记忆猜 API。

## 项目概述

- Paseo 看板插件（plugin id：`paseo-kanban`，`version: 1.0.0，requirements.paseo: >=0.22.4`）。
- 以 **session（agent 会话）为卡片粒度**聚合本机与远程 daemon 的活跃会话，提供泳道 / 列表 / 甘特图三种视图。
- 安装方式：`paseo plugin install <本仓库绝对路径>`（directory source，信任模式运行）。

## 仓库结构

```
paseo-plugin.json          # 插件 manifest；改 paseo 版本要求在这里
index.client.tsx           # 客户端入口：addScreen/addSidebarHeaderItem 或 FooterItem/addCommandCenterItem
index.server.ts            # daemon 侧入口：仅 registerSettings
shared/                    # 两端共用（纯逻辑，禁止 Node/RN API）
  model.ts                 #   基础纯函数：activity 派生、PR 摘要、时间格式化、provider 图标/标签
  session-model.ts         #   SessionCard 模型、泳道 lane 划分、甘特条计算（全部纯函数，核心逻辑都在这里）
  contracts.ts             #   客户端 Host 快照类型（无自定义 RPC）
  permissions.ts           #   全 Host 权限收集、摘要、安全分级与 action 匹配
  preferences.ts           #   defineSettings 视图偏好（view/laneDimension/ganttWindow）
  session-model.test.ts    #   纯函数单测
client/                    # app 内运行（仅 React Native API）
  kanban-surface.tsx       #   主 surface：数据装配、过滤、工具栏、视图分发
  multi-host.ts            #   官方 app client 借用、并发分页拉取、8s 单机隔离与直接操作
  sidebar-placement.ts     #   纯函数：按平台 + 视口宽度（<600 compact）决定 header/footer，并绑定尺寸变化
  messages.ts              #   defineTranslations({ resources: { en, "zh-CN" } })
  i18n.ts                  #   枚举/相对时间 helper（供 client 组件配合 useTranslation(messages)）
  locales/                 #   en.json / zh-CN.json（key 与占位符由 tests/messages.test.ts 校验）
  views/                   #   swimlane-view / list-view / gantt-view
  components/              #   ask-bar / session-card（Worker 拓扑、PlanBadge）/ filter-bar
tests/                     # 纯 Node 单测（放在 client/ 外，避免 client 引入 Node API）
  messages.test.ts         #   en/zh-CN key、占位符、复数回退与日期 formatter
  sidebar-placement.test.ts #   resolveSidebarSection 与 bindSidebarPlacement 单测
  multi-host.test.ts        #   并发、分页、离线/超时隔离与目标 Host 操作
```

## 硬性约束（违反即构建失败或线上 bug）

1. **运行时边界**：根目录只允许两个入口文件；`client/` 禁止 import `server/`（反之亦然）；`shared/` 禁止 Node/RN API；client 里禁止任何 `node:` import（含类型传递依赖）。
2. **移动端兼容**：client 只用 React Native 组件（`View/Text/Pressable/ScrollView/TextInput/ActivityIndicator/Linking`），禁止 HTML 元素、`className`、`onClick`；禁止访问 DOM 全局与浏览器存储。改完 client 必跑审计：
   ```bash
   grep -rnE "document\.|window\.|localStorage|navigator\.|className=|onClick=" client/ index.client.tsx
   # 应零命中
   ```
3. **主题**：所有颜色必须取自 `theme.colors`（11 个 token），样式用 `useMemo(() => createStyles(theme, compact), [theme, compact])` 重建；theme 未覆盖的状态色走 `shared/colors.ts` 的镜像调色板（按 `themeScheme` 明暗取值）。禁止硬编码颜色（identity 调色板除外）。
4. **布局**：`layout.compact` 为 true 时必须有合理的紧凑形态（泳道退化分节纵列、工具栏图标化）。
5. **原生 API**：数据与操作走官方 `getPaseoClient(serverId)`，不添加跨机自定义 RPC；第三方 metadata 必须防御解析。
6. **提交纪律**：在任何代码修改前先创建 feature 分支（`git checkout -b feature/<描述>`）；改动完成后按「Worktree 工作流」合并回源仓库 main 并推送，除此之外严禁直接提交/推送到 main。
7. **i18n**：所有用户可见文案走 Paseo 官方翻译 API。宿主层持久标签（screen title、sidebar title、Command Center title）用 `messages.message(...)`，UI 内用 `useTranslation(messages)`；`shared/` 保持纯函数边界，不引入 React 或 `@getpaseo/plugin/client`（保留原有英文导出供测试/模型复用）。新增文案需同时更新 `client/locales/en.json` 与 `client/locales/zh-CN.json`：key 必须在 en 中存在且不含 `.`、占位符完全一致；复数在 en 写 `_one` + `_other`，zh-CN 也需写 `_one` + `_other`（值可相同），以兼容缺少中文 `Intl.PluralRules` 数据的运行时（避免 `count: 1` 回退英文）。改完跑 `npm test`（含 `tests/messages.test.ts` 校验，防止 `validateResources` 运行时抛错）。

## 关键设计（改之前先理解）

- **数据流（方案 A）**：客户端 `useHosts()` 获取所有 App 注册 Host；每个 Host 独立 TanStack Query（30s 轮询）借用 `getPaseoClient(serverId)`，并发分页拉取 workspaces/agents（includeBackground、includeArchived: false），8s 超时并隔离错误。离线/连接中 Host 留在过滤栏，不读取旧快照。禁止自行创建/关闭 app 的 client、维护连接池或读取浏览器注册表。
- **部署**：App/daemon >=0.22.4；每台 daemon 安装并 enable 插件，仅注册自身 boardPreferences。跨 Host 操作直接对目标 client，workspace 改名用 `setTitle()`，归档需检查返回 archivedAt/error，不能把被 warnings 阻止的操作当成功。
- **session 粒度**：根 Agent 为卡片，同 Host 子 Agent 经父标签归组；跨 workspace 的子卡片仍保留独立展示能力，父卡片拓扑也能看到它。隐藏子会话仅隐藏独立子卡片并默认收起列表，必须保留 children 数据，dense 模式也显示拓扑胶囊。胶囊展开显示 Profile、模型家族、状态、耗时并可直达子会话；阻止事件冒泡。
- **Ask Bar**：从未经过 Host/provider/activity/hideSubagents 过滤的所有在线 Host 的未归档 Agent 收集权限，包括无 workspace 的 Agent 和隐藏 Worker。question 仅打开原会话回复；危险命令/危险 action 仅打开确认（可拒绝）；普通工具权限用行为匹配唯一 action id，多 Allow 意图交回会话。权限响应后刷新对应 Host，先答先赢错误需友好提示。
- **Plan**：防御解析 `workspace.metadata["profileDispatch.planSummary"]`；无效返回 null，读取 title/total/done/ready/running/failed/openBlocking/updatedAt。卡片及 workspace 头部显示进度与阻塞警示，禁止自定义跨机 RPC。
- **未读标记**：用目标 Agent 的 `metadata["paseoKanban.unreadAt"]` 存 ISO 时间戳，null 删除；有效时间戳与 attentionTimestamp 比较，仅将 idle 提升到 unread（不能用 metadata 写入也会更新的 updatedAt 判断过期），打开根/子会话时清除目标的标记。metadata 拒绝需 toast。与 Paseo 原生 attention 绿点独立。旧 marks.json 不搬运，避免跨 Host id 混淆。
- **点击行为**：`navigation.openAgent/openWorkspace({ agentId/workspaceId, serverId })` 支持全平台跨 Host；不传 focusHost，保留侧边栏筛选。没有导航能力时明确提示，不在服务端拉起桌面应用。
- **视图偏好**：`useSettings(boardPreferences)`（host 作用域持久化），未 ready 时用默认值。
- **侧边栏入口位置（按平台 + 视口 compact/wide 切换）**：判断依据与 Paseo 宿主侧边栏的 `COMPACT_VIEWPORT_MAX_WIDTH = 600` 对齐，纯函数在 `client/sidebar-placement.ts`。仅在原生端（`Platform.OS` 为 `ios`/`android`）且视口处于 compact 宽度（`width < 600`，如 iPhone、Android 手机、iPad Slide Over 极窄分屏）时调用 `addSidebarHeaderItem`，显示在顶部「使用情况（Usage）」下方的 Plugins 分组；其余所有情况——iPad 正常全屏/宽分屏（`width >= 600`）、Android 平板宽屏、桌面 Electron、Web——都调用 `addSidebarFooterItem`，宽屏在左侧底部 Footer 区与「使用情况」同区，窄屏 Web 收进「更多（More）」菜单。原生端通过 `Dimensions.addEventListener("change", ...)` 监听分屏/旋转导致的宽度变化，并利用宿主传给侧边栏组件的权威 `layout.compact` 互补纠正（`syncCompact`，在 `useEffect` 中触发，仅原生端生效）；跨过 600 阈值时先注册新 section 入口、成功后再移除旧入口（注册失败保留旧入口），运行中无效宽度（`0`/`NaN`/负数）直接忽略避免抖动；cleanup 时移除当前入口、取消监听并防晚到事件重注册；Web/桌面端始终 footer，不挂监听。启动瞬间宽度异常时兜底：iPad 默认 footer，其余原生端默认 header。**绝不能同时注册 header 和 footer**：桌面端 `useVisibleSidebarNavItems()` 按「是否注册」判断，即便组件返回 `null` 也会渲染空导航条和分割线。
- **i18n**：`client/messages.ts` 用 `defineTranslations` 注册 `en` 与 canonical `zh-CN`；宿主层标签用 `messages.message(...)` 自动跟随 Paseo App 语言（`zh-CN` 显示「看板」，`en` 显示 `Kanban`），UI 内文案用 `useTranslation(messages)` + `client/i18n.ts` helper。语言切换实时生效。

## 已知平台限制（不要试图"修复"，是 paseo 侧的缺口）

- 插件没有内置侧边栏 reveal API（explorer 侧边栏只列 Files/Changes/PR，不列 agent）。
- agent/workspace 只有 createdAt/updatedAt/activityAt/statusEnteredAt/attentionTimestamp 等字段，**无历史状态流转记录** → 甘特条是生命期而非状态迁移。
- 全局 surface 里没有 `PluginClientStateProvider`，`useWorkspace/useAgent` 只在 workspace 面板内可用 → surface 数据用 useHosts + getPaseoClient。
- app.paseo.sh 托管 web app 构建可能落后于桌面 app，属宿主版本问题，不要在插件侧绕行。

## 开发命令

```bash
npm install                # 首次
npm run typecheck          # 改完必跑，零错误为准
npm test                   # tsx --test shared/*.test.ts tests/*.test.ts
paseo plugin reload paseo-kanban   # 改代码后重载（禁止重启 daemon——会杀掉正在跑的会话）
paseo plugin logs paseo-kanban     # daemon 侧日志
paseo plugin ls            # 确认 running 无 error
```

## Worktree 工作流

本仓库通常在 paseo 创建的 worktree（`~/.paseo/worktrees/<id>/<name>`）中迭代，源仓库位于 `<repo-root>/paseo-kanban`（同时是插件的 directory 安装目录）：

1. 改动在 worktree 的 feature 分支上完成、通过全部验证后提交。
2. 到源仓库把 feature 分支合并进 `main` 并 `git push` 到远端，保证源目录始终最新。
3. 在**源仓库目录**执行 `paseo plugin reload paseo-kanban` 让 daemon 加载新代码——在 worktree 里 reload 无效（daemon 加载的是安装目录的代码）。

## 验证要求（UI 改动必做）

1. `npm run typecheck && npm test` + 上面的移动端审计 grep。
2. `paseo plugin reload paseo-kanban` 且 `paseo plugin ls` 为 running。
3. 浏览器实测：用 Tabbit（`~/.local/bin/tabbit-cli`）打开 `https://app.paseo.sh`（已连本机 daemon）或直接访问看板 URL：
   `https://app.paseo.sh/h/<serverId>/plugin/paseo-kanban/surface/kanban`（旧链接 `/sidebar/kanban` 仍由宿主兼容解析）
   端到端点击验证改动点 + 截图确认渲染 + 检查相邻功能无回归；主题切换（Settings→外观）后颜色仍正确；窄视口 compact 正常。桌面 app 无法被 agent 直接操作，浏览器验证一律走 web 端。
4. 不要在用户的真实数据上测破坏性操作（归档、改名）；标记未读通过目标 Agent metadata 核对。Worker 在指定 worktree 完成类型/单测/审计后交回主 Agent，安装目录仍指向源仓库时由主 Agent 合并并重载后进行浏览器验收，不把旧插件运行态当作新代码验证。

## 参考依赖（相对本仓库的路径）

> 注意：在 worktree 中工作时，`../paseo`、`../paseo-fleet-dashboard` 并不存在——参考仓库位于原仓库位置，即源仓库旁边的 `<repo-root>/paseo` 与 `<repo-root>/paseo-fleet-dashboard`。

- **`../paseo`**（paseo 源仓库，API 事实来源）：
  - 插件客户端 API 类型：`packages/plugin/src/client/contracts.ts`（addSurface/addWorkspacePanel/openPanel/导航/SettingsState）
  - PluginTheme 与快照类型：`packages/plugin/src/contracts.ts`
  - 面板内 hooks：`packages/plugin/src/client/client-state.tsx`
  - app 侧插件宿主实现：`packages/app/src/plugins/`（surface-screen、client-runtime、navigation、actions、workspace-panels/）
  - 协议 schema（PaseoAgent/PaseoWorkspace 字段）：`packages/protocol/src/messages.ts`
  - 官方插件参考（维护者指引）：`public-docs/plugins/v0.8/reference.md`、`docs/plugins.md`
  - 示例插件：`plugin-examples/`（local-plugin 实时订阅、settings 设置、modal-ui 面板）
- **`../paseo-fleet-dashboard`**（本项目的代码起点，MIT/Apache-2.0，见 LICENSE/NOTICE）：多 daemon 聚合、hosts 管理、离线缓存、状态派生的原始实现，移植后已独立演化，**两仓库零依赖零共享**。
- 仓库内文档：`README.md`（用户视角功能说明与已知限制）。

## 血统与许可

以 paseo-fleet-dashboard 一次性复制为起点（其上游：paseo-x-comms Apache-2.0、agents-dash-list MIT）。改动保持 MIT；LICENSE、LICENSE-APACHE、NOTICE 必须保留并随新来源补充。
