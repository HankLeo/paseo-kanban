# Paseo Kanban v1.0.0

一个 Paseo 看板插件：以 **session（agent 会话）为卡片粒度**，聚合本机与远程 daemon 上的活跃会话，提供**泳道 / 列表 / 甘特图**三种可切换视图。主题自动跟随 Paseo app。v1.0.0 将看板升级为轻量编排驾驶舱：跨 Host 待批权限/提问收件箱、父卡片子 Worker 拓扑和任务图进度。

## 安装

需要 Paseo App 与 daemon **>=0.22.4**。在每台 daemon 上分别安装并 enable 插件，在 App 中注册并连接所需 Host 即可；插件没有额外的跨机连接配置。桌面、Web、iOS 和 Android 使用相同的官方客户端 API。

```sh
npm install
npm run typecheck
paseo plugin install "$PWD"
paseo plugin enable paseo-kanban
```

侧边栏入口按平台与视口形态自动放置：仅原生端（iOS/Android）处于 compact 宽度（`< 600`，如手机竖屏、iPad Slide Over 极窄分屏）时位于顶部 header，显示在「使用情况（Usage）」下方的 Plugins 分组；iPad 正常全屏/宽分屏、Android 平板宽屏（`>= 600`）以及桌面/Web 都位于底部 footer，宽屏在底部 Footer 区与「使用情况」同区，窄屏 Web 收在「更多（More）」菜单里。原生端分屏或横竖屏旋转跨过 600pt 阈值时会实时切换位置，无需重载插件。也可以通过 Command Center（`Cmd+K`）搜索「看板 / Open kanban board」打开。界面语言跟随 Paseo App 语言在 `en` 与 `zh-CN` 间实时切换。远程 Host 在 Paseo App 的主机管理中添加，在线后自动出现在看板。

## 三种视图

| 视图 | 说明 |
|---|---|
| **泳道（Swimlane）** | 行 = 泳道（可按 workspace / host / project 切换），列 = 5 种会话状态（Waiting / Unread / Working / Failing / Idle）。窄屏自动退化为按泳道分节的纵向列表。 |
| **列表（List）** | 按 workspace 分节的会话卡片流，按状态优先级 + 最近活动排序；节头提供 workspace 改名与归档。 |
| **甘特图（Gantt）** | 行 = 会话（按 workspace 分节），条 = 会话生命周期（创建 → 最近活动，进行中的画到当前时刻），按当前状态着色；时间窗 24h / 7d / 30d 可切换，带 "now" 参考线。 |

视图、泳道维度、时间窗会通过插件设置按 host 持久化。

## 点击行为

- **点卡片 / 甘特条 / 子会话条目**：通过宿主 `navigation.openAgent({ agentId, serverId })` 在 Paseo app 内跳转到对应会话，本机与远程 host 均可直接打开（客户端需已注册目标 host）。
- **点卡片上的 workspace 名**：跳转到该 workspace 页面。
- 子 Worker 聚合胶囊在默认隐藏子会话及泳道 dense 模式下仍显示；点击原位展开每个 Worker 的 Profile、模型家族、状态和耗时，并可直达其会话。

## 能力清单

- 客户端原生多 Host 聚合：通过官方 `0.22.4` 的 `useHosts()` 获取 App 注册的所有 Host，通过 `getPaseoClient(serverId)` 直接并发分页读取各在线 Host 的工作区和未归档 Agent。每台 Host 独立 8s 超时，30s 轮询和手动刷新；离线/连接中的 Host 保留不可达提示，单机失败不阻塞其他机器。
- 顶部 **Ask Bar**：收集所有在线 Host 的待批权限和提问，包括被过滤或隐藏的子 Worker。默认展示前 3 条，可展开全部或折叠；普通工具权限可一键允许/拒绝，有明确 action 时传递 action id。自由提问只提供打开会话回复；高危命令高亮并需打开原会话确认，仍可直接拒绝。其他端先处理时显示友好提示并刷新对应 Host。
- **manage_plan 进度**：直接读取工作区 `metadata["profileDispatch.planSummary"]`，在卡片和工作区头部显示 `Plan 2/4 · 1 blocking`，完成时显示 ✓；脏数据忽略，无自定义跨机 RPC。需要编排插件主动写入该摘要，缺少字段时不显示徽章。
- host、agent provider（All providers / Claude / Codex …，按快照中真实存在的 provider 生成）与 5 种会话状态的过滤。默认不勾选展示 `idle`（空闲）会话，仍可在顶部状态筛选栏点击「空闲 / Idle」手动勾选查看。另有默认开启的「隐藏子会话 / Hide sub-sessions」开关：开启后默认收起父卡片的子会话列表，并隐藏独立成卡的子会话；父卡片的 Worker 拓扑胶囊始终保留，点击可展开。
- 会话快捷操作：打开、归档（进行中/等待确认的会先确认）、标记/取消未读。未读标记通过目标 Agent 的原生 `metadata["paseoKanban.unreadAt"]` 写入/清除，跨客户端共享，打开会话时自动清除。该命名空间仍属于插件，Paseo 侧边栏的原生 attention 绿点不受此字段控制。Host 不支持 metadata 时会明确提示写入失败。
- workspace 操作：内联改名、归档（列表视图节头有入口）。
- 主题跟随：全部颜色取自 `theme.colors`，随 Paseo 主题（含自定义主题）实时更新；明暗方案从背景亮度推导。
- 移动端适配：仅使用 React Native 组件，compact 布局下泳道与甘特自动退化。
- 完整 i18n：使用 Paseo 官方插件翻译运行时，支持 `en` / `zh-CN`，侧边栏入口、Settings > Sidebar、Screen 标题、Command Center、过滤器、卡片、三种视图、提示与无障碍标签均跟随 App 语言切换。

## 多台机器与数据存储

每台 daemon 仅负责自身插件设置，服务端只注册视图偏好。App 使用已认证的官方客户端连接直接读写目标 Host，插件不持有连接池、不保存配对凭据、不访问浏览器存储、不镜像 Host 注册表，也不创建 snapshot/hosts/marks 文件。多 daemon 的同名侧边栏贡献由 Paseo 合并。

未读时间戳存于各 Agent 的原生 metadata；Plan 摘要由编排插件写入各 workspace 的 metadata。视图偏好仍按当前插件实例的 Host 持久化。与 fleet-dashboard 不共享数据。

从 v0.1.0 升级时，旧的 hosts/app-hosts/snapshot/marks 文件不再读取，保留在原 plugin-data 目录中；需要的 Host 请注册到 App，旧未读标记不会自动搬运到 Agent metadata，避免误写其他机器上的同 id 会话。

## 已知限制

- Paseo 不暴露会话的历史状态流转，甘特条表示**生命期**而非状态迁移。
- 看板为只读 + 快捷操作，不支持拖拽改状态（状态是从实时数据派生的）。
- 远程 host 跳转依赖 Paseo 客户端已注册并连接该 host；客户端缺少该 host 时无法直接打开其会话。

## 来源

本项目以 [`paseo-fleet-dashboard`](../paseo-fleet-dashboard) 的一次性代码复制为起点，改造为 session 粒度的看板；其跨 daemon 盘点方案改编自 [`paseo-x-comms`](https://github.com/xpufx/paseo-x-comms)（Apache-2.0），最初设计源自 [`agents-dash-list`](https://github.com/panrafal/paseo-plugins/tree/main/agents-dash-list)（MIT）。详见 `LICENSE` 与 `NOTICE`。

## 开发

```sh
npm run typecheck   # 类型检查
npm test            # shared 纯函数、客户端多 Host 与 i18n 单测（tsx --test）
paseo plugin reload paseo-kanban   # 改完代码后重载
paseo plugin logs paseo-kanban     # 查看 daemon 侧日志
```
