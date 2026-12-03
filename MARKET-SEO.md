# 让 AI / 市场更容易找到这个插件（市场搜索优化）

> 2026-12-04 整理。面向两个入口：**DSH 内置市场搜索**（词法匹配，看目录 description）和**外部 AI**（看 GitHub README / npm / 索引站）。

## 0. 状态（2026-12-04）

- ✅ npm 已发布 **1.1.1**（1.1.0 功能 + 1.1.1 纯文档；tag `v1.1.0` / `v1.1.1` → Actions 成功）；
- ✅ GitHub About 描述与 Topics 已设置；
- ✅ 市场 PR **#20913** 已创建（`awesome-dsh-plugin/awesome-dsh-plugin`，mergeable，2 files），等合并后 `plugins.json` 刷新生效；
- ⏳ 合并后用本文第 6 节的词在 DSH 市场搜索验证。

## 1. 市场搜索怎么算（实测 `dshmarket` 代码）

字段权重：`name` / `npm` 700 · `owner` 400 · 当前语言 description **280** · 另一语言 description 240 · category 180。

- 查询分词后，**同一个字段里必须包含全部词**才命中；
- 整串命中 +200、完全相同 +300、词分散 +150；
- 相关性只在**同分时**才按下载 / 星标 / 新增时间排序。

结论：**description（中英各一条）是主战场**；README 正文不参与市场搜索，但影响外部 AI 和点击率。

## 2. 已改好的文件（本仓库）

| 文件 | 做了什么 |
| --- | --- |
| `catalog-entry.yml` | 更新 en/zh 描述，补「usage / recharge / spend / tracker / 充值 / 消费 / 记录 / 统计」等用户会搜的词；`category` 改为 `usage`；icon 用 GitHub 托管的位图 |
| `README.md` | H1 带关键词；新增 `Quick answer`、`When to use it`、`FAQ`、中文「常见问题」；安装/限制说明保留 |
| `package.json` | description 补 usage / recharge / spend tracker；keywords 补 `usage` `quota` `billing` `recharge` `top-up` `spend` `cost` `tracker` `pricing` `peak-hours` 等 |

## 3. 提交市场条目（需要你账号，PR 一次）

目标文件：`awesome-dsh-plugin` 仓库的 `data/plugins/zy12342__usage-widget.yml`。

最省事：GitHub 网页打开
`https://github.com/zy12342/awesome-dsh-plugin/blob/main/data/plugins/zy12342__usage-widget.yml`
→ 铅笔编辑 → 用本仓库 `catalog-entry.yml` 的内容整份替换 → Commit → 页面会自动引导 **Propose changes / Create pull request**。

- PR 标题建议：`Update usage-widget listing: usage / recharge / spend search terms`
- PR 说明：只改描述与分类，让「余额」「充值记录」「消费统计」「usage widget」等查询能命中；分类从 ui 调整为 usage。
- 提交前确认 YAML 里含 `: ` 的描述已用引号（这里已用单引号）。

> 合并后 `awesome-dsh-plugin.com/plugins.json` 重新生成，DSH 市场重启/刷新后生效；**不要手工改该仓库 README**。

完整 YAML（可直接整份替换该文件；本目录的 `catalog-entry.yml` 被 `.gitignore` 忽略，内容以这里为准）：

```yaml
url: https://github.com/zy12342/usage-widget
name: zy12342/usage-widget
category: usage
description:
  en: 'Sidebar balance and usage widget for DeepSeek Harness: account balance, bonus credit, official peak/off-peak pricing period, and a local recharge / spend tracker with manual start-end sessions; ruby/amber/jade/gold balance tiers and a low-balance warning.'
  zh: 'DSH 侧边栏余额与用量组件：余额查询、赠送额度、官方高峰 / 空闲计费时段，以及本机充值 / 消费记录（开始 / 结束手动统计）；余额四档质感与低余额提醒。'
icon: https://raw.githubusercontent.com/zy12342/usage-widget/main/assets/icon-round-512.png
```

## 4. GitHub 仓库设置（需要你在网页点）

- **About 描述**（现在是空的，务必补）：
  `Sidebar balance & usage widget for DeepSeek Harness: account balance, bonus credit, peak/off-peak pricing period, and a local recharge / spend tracker.`
- **Topics** 建议：
  `dsh-plugin`, `dsh`, `deepseek-harness`, `cordis`, `balance`, `usage`, `quota`, `sidebar`, `widget`, `pricing`, `peak-hours`
- 确认仓库公开、默认分支是 `main`、顶部 README 正常渲染（GitHub 会把 README 喂给外部 AI/搜索引擎）。
- 发版后建 **GitHub Release**（打 tag），索引站会拿到新版本与更新时间。

## 5. npm 与发布

- 当前 npm 最新 `1.0.3`，本地已是 `1.1.0`：按 `PUBLISH.md` 发布（tag 自动发 npm），发版后目录/索引站的「最近更新」和下载量都会刷新。
- npm 页面展示的是发布包里的 README（本仓库根 README），关键词与描述已更新；预览检查 `npm pack --dry-run`。

## 6. 验证（发布 / PR 合并后）

在 DSH 市场搜索框里试这些词，应该都能看到本插件（括号内是本地算法评估的相关性分）：

- `usage widget`（900，命中 name）
- `balance usage`（430）
- `recharge spend`（480）
- `余额 消费`（430）
- `充值 记录`（430）
- `消费 统计` / `用量 统计`（430）
- `余额 充值 消费`（430）

同时确认：搜 `approval notification` 等**不应**出现本插件（分类/描述不相关），结果里没有同名但不相关的插件。

## 7. 外部 AI 入口（README 已做）

- H1 与开头一句同时出现 balance / usage / recharge / spend / 充值 / 消费 等词；
- `When to use it` 用用户会问的句子（"怎么在 DSH 里看余额"、"能不能统计一段时间的消费"）；
- `FAQ` 与中文「常见问题」提供可直接引用的答案与限制（只覆盖采样之后、需要开始/结束、无需 API key）；
- 索引站：dshplugin.online 目前**没有**本插件，补齐 GitHub About/Topics 后可等抓取或主动提交。

## 8. 诚实性约束

描述只写真实能力（余额、赠金、计费时段、本机充值/消费记录）；不要加「token 用量统计」「消费明细导出」等未实现的说法——维护者会按代码核对，外部 AI 引用错误信息也会反噬。
