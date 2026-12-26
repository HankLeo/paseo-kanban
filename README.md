# Paseo Kanban

一个 Paseo 看板插件：以 **session（agent 会话）为卡片粒度**，聚合本机与远程 daemon 上的活跃会话，提供**泳道 / 列表 / 甘特图**三种可切换视图。主题自动跟随 Paseo app。

## 安装

```sh
npm install
npm run typecheck
paseo plugin install "$PWD"
```

侧边栏入口按平台与视口形态自动放置：仅原生端（iOS/Android）处于 compact 宽度（`< 600`，如手机竖屏、iPad Slide Over 极窄分屏）时位于顶部 header，显示在「使用情况（Usage）」下方的 Plugins 分组；iPad 正常全屏/宽分屏、Android 平板宽屏（`>= 600`）以及桌面/Web 都位于底部 footer，宽屏在底部 Footer 区与「使用情况」同区，窄屏 Web 收在「更多（More）」菜单里。原生端分屏或横竖屏旋转跨过 600pt 阈值时会实时切换位置，无需重载插件。也可以通过 Command Center（`Cmd+K`）搜索「看板 / Open kanban board」打开。界面语言跟随 Paseo App 语言在 `en` 与 `zh-CN` 间实时切换。需要远程 daemon 时，在远程机器上运行 `paseo daemon pair --json`，然后在看板顶部 **Add host** 粘贴配对 URL（或直接填 daemon 地址）。

## 三种视图

| 视图 | 说明 |
|---|---|
| **泳道（Swimlane）** | 行 = 泳道（可按 workspace / host / project 切换），列 = 5 种会话状态（Waiting / Unread / Working / Failing / Idle）。窄屏自动退化为按泳道分节的纵向列表。 |
| **列表（List）** | 按 workspace 分节的会话卡片流，按状态优先级 + 最近活动排序；节头提供 workspace 改名与归档。 |
| **甘特图（Gantt）** | 行 = 会话（按 workspace 分节），条 = 会话生命周期（创建 → 最近活动，进行中的画到当前时刻），按当前状态着色；时间窗 24h / 7d / 30d 可切换，带 "now" 参考线。 |

视图、泳道维度、时间窗会通过插件设置按 host 持久化。

## 点击行为

- **点卡片 / 甘特条 / 子会话条目**：通过宿主 `navigation.openAgent({ agentId, serverId? })` 在 Paseo app 内跳转到对应会话，本机与远程 host 均可直接打开（客户端需已注册目标 host）；旧版宿主不支持跨 host 导航时回退桌面端打开。
- **点卡片上的 workspace 名**：跳转到该 workspace 页面。
- 子 agent 会话嵌在父卡片内，可独立点击直达。

## 能力清单

- 多 daemon 聚合：本机 + 远程 host，30s 快照缓存 + 手动刷新。远程 host 有三个来源（按 `serverId` 自动去重）：
  - **daemon 已连接主机（自动）**：直接复用本机 Paseo daemon 已注册的互联主机（`paseo.hosts`），无需重复配置凭据，在移动端或跨机访问时同样生效。
  - **app 注册表镜像（自动）**：看板客户端会读取 Paseo app 自己的 host 注册表（web/桌面端经 AsyncStorage 落地的 `@paseo:daemon-registry`）并镜像到 daemon 侧，补充仅在 app 中添加、尚未注册到 daemon 的 host。仅支持 directTcp 与 relay 连接；跨机访问时自动忽略远端 app 的回环（`localhost`）地址，且可路由连接会自动接管旧的回环记录。
  - **手动添加**：顶部 **Add host**（配对 URL / 直连地址），重名或同 `serverId` 时优先。
  - 两个本地文件独立存储（app-hosts.json 按 app 实例分区合并，见下节；hosts.json 为手动管理）。
- host、agent provider（All providers / Claude / Codex …，按快照中真实存在的 provider 生成）与 5 种会话状态的过滤。默认不勾选展示 `idle`（空闲）会话，仍可在顶部状态筛选栏点击「空闲 / Idle」手动勾选查看。另有默认开启的「隐藏子会话 / Hide sub-sessions」开关：开启后不展示嵌在父卡片内的子会话，也隐藏因父会话不可见或跨 workspace 而单独成卡的子会话；点击可切换显示。
- 会话快捷操作：打开、归档（进行中/等待确认的会先确认）、标记/取消未读。**未读标记为插件私有**（存于 marks.json，打开会话时自动清除），paseo 未开放设置原生未读/attention 的 API，因此不会同步到 paseo 侧边栏的绿点。
- workspace 操作：内联改名、归档（列表视图节头有入口）。
- 离线容错：host 不可达时展示最近一次成功快照并标记 `cached`，不阻塞其他 host。
- 主题跟随：全部颜色取自 `theme.colors`，随 Paseo 主题（含自定义主题）实时更新；明暗方案从背景亮度推导。
- 移动端适配：仅使用 React Native 组件，compact 布局下泳道与甘特自动退化。
- 完整 i18n：使用 Paseo 官方插件翻译运行时，支持 `en` / `zh-CN`，侧边栏入口、Settings > Sidebar、Screen 标题、Command Center、过滤器、卡片、三种视图、提示与无障碍标签均跟随 App 语言切换。

## 数据存储

远程 host 连接串与本地缓存均以仅属主权限存放：

```text
$PASEO_HOME/plugin-data/paseo-kanban/app-hosts.json   # app host 注册表镜像（凭据级，按 app 实例分区替换）
$PASEO_HOME/plugin-data/paseo-kanban/hosts.json      # 手动添加的远程 host（凭据级，含配对材料）
$PASEO_HOME/plugin-data/paseo-kanban/snapshot.json   # 最近一次成功快照（离线展示用）
$PASEO_HOME/plugin-data/paseo-kanban/marks.json      # 会话未读标记
```

与 fleet-dashboard **不共享任何数据**；两个插件可独立安装、互不影响。

## 多台机器安装同一插件

家里与公司（或任意多台）机器可以各自安装本插件，app / web 客户端会自动协同，无需插件侧配置：

- **侧边栏只有一个 Kanban 条目**：app 按「插件 id + 贡献 id」合并多个 daemon 的同名贡献，不会出现重复入口。
- **优先当前 host 的实例**：在哪个 host 的上下文里打开看板，就由那个 daemon 上的插件实例提供服务（在家的 app 默认浏览本地 host，即用家里 daemon 的插件）；当前 host 未安装时回退到本会话内手动切换过的实例。多实例时面板头部会出现 host 切换器，可手动指定并记住（会话级）。
- **app 注册表镜像按 app 分区**：每台机器的 app 只替换自己分区的镜像，互不覆盖——例如家里 app 打开由公司 daemon 提供的看板时，不会冲掉公司 app 镜像的远程 host。同一 daemon 被多个 app 镜像时，由先镜像的 app 稳定持有，属主不再列出后才由其他 app 接管。
- **数据按 daemon 隔离**：未读标记、手动 host、视图偏好分别存于各自 daemon 的 `plugin-data`，互不同步。

前提是两台机器的 app 与 daemon 均为 0.13+（本插件要求 `requirements.paseo: >=0.13.0`）。

## 已知限制

- Paseo 不暴露会话的历史状态流转，甘特条表示**生命期**而非状态迁移。
- 看板为只读 + 快捷操作，不支持拖拽改状态（状态是从实时数据派生的）。
- 远程 host 跳转依赖 Paseo 客户端已注册并连接该 host；客户端缺少该 host 时无法直接打开其会话。

## 来源

本项目以 [`paseo-fleet-dashboard`](../paseo-fleet-dashboard) 的一次性代码复制为起点，改造为 session 粒度的看板；其跨 daemon 盘点方案改编自 [`paseo-x-comms`](https://github.com/xpufx/paseo-x-comms)（Apache-2.0），最初设计源自 [`agents-dash-list`](https://github.com/panrafal/paseo-plugins/tree/main/agents-dash-list)（MIT）。详见 `LICENSE` 与 `NOTICE`。

## 开发

```sh
npm run typecheck   # 类型检查
npm test            # server、shared 纯函数与 tests 文案校验单测（tsx --test）
paseo plugin reload paseo-kanban   # 改完代码后重载
paseo plugin logs paseo-kanban     # 查看 daemon 侧日志
```
