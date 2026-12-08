# 发布检查单：dsh-auto-team@0.2.25（npm 元数据 / 市场条目自洽性）

- 任务：t2（QA）— 复核 t1 补的 npm 元数据与市场目录条目的自洽性，产出发布检查单
- 日期：2026-12-08（Asia/Shanghai）
- 复核环境：`/Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team`，HEAD `25a8e70`，工作区仅 `package.json` 改动（`git status --porcelain | wc -l` = 1）
- 工具版本：node v26.11.1 / npm v11.20.0 / registry https://registry.npmjs.org/
- 范围限制：本次只读 + 写本文件；未改 `src/`、未改 `package.json`、未 `git commit`、未真正 publish

## 0. 结论

| 维度 | 结论 | 依据 |
|---|---|---|
| npm 元数据完整性（repository/homepage/bugs/publishConfig/keywords） | **通过** | §2 逐项与真实仓库、`gh` 回读一致；`npm publish --dry-run` 退出码 0 |
| 元数据与真实仓库 `maliang/dsh-auto-team` 自洽 | **通过** | `gh repo view` = `{"name":"dsh-auto-team","url":"https://github.com/maliang/dsh-auto-team"}`；remote 指向同一仓库 |
| 市场条目 YAML 与 package.json 自洽 | **通过（1 条 WARN 用词偏差）** | 14 条检查 13 PASS / 1 WARN（§4），WARN 为「队长 vs 领队」措辞，不阻塞 |
| pack 内容与 `files` 白名单 | **通过** | 9 文件，无 `src/`、`test/`、`docs/`、`.env`、`logs/`、`*.map`（§5） |
| 发布能否由 Agent 直接完成 | **阻塞** | 本机无任何 npm 凭据（§7 三条阻塞点），必须用户 `npm login` 或提供 token 后由用户执行 |

一句话：**代码侧元数据已就绪、可以发布；发布动作卡在“没有 npm 凭据”这一件事上。**

## 1. 复验命令与退出码

| # | 命令 | 退出码 | 说明 |
|---|---|---|---|
| C1 | `gh repo view maliang/dsh-auto-team --json name,url` | 0 | 输出 `{"name":"dsh-auto-team","url":"https://github.com/maliang/dsh-auto-team"}` |
| C2 | `git remote -v` | 0 | `origin git@github.com:maliang/dsh-auto-team.git` |
| C3 | `gh api repos/maliang/dsh-auto-team --jq '{full_name,html_url,private,has_issues}'` | 0 | `private:false`、`has_issues:true`、默认分支 `master` |
| C4 | `gh api repos/awesome-dsh-plugin/awesome-dsh-plugin/contents/data/plugins/maliang__dsh-auto-team.yml --jq .content \| base64 -d > /tmp/market-entry.raw.yml` | 0 | 960 B，5 个顶层键 |
| C5 | `node /tmp/qa-market.mjs` | 0（13/14 PASS，1 WARN） | 解析 YAML → `/tmp/market-entry.json` + 市场规则校验（§4） |
| C6 | `npm publish --dry-run --loglevel verbose` | 0 | 9 文件 / 437.3 kB tarball（§6） |
| C7 | `npm pack --dry-run --json` | 0 | 逐文件清单（§5） |
| C8 | `npm whoami` | 1（ENEEDAUTH） | 无凭据（§7） |
| C9 | `npm view dsh-auto-team version` | 1（E404） | 包名未被占用，本次是**首次发布** |
| C10 | `node -e "…p.repository/homepage/bugs/publishConfig 非空…"` | 0 | 四个字段均存在且非空 |
| C11 | `pnpm typecheck`（t1 门禁，引用） | 0 | `tsc --noEmit` 通过；本次未改 TS |

> 关于 `/tmp/market-entry.json`：上游文件是 **YAML**，而验收门禁对该路径做 `JSON.parse`，因此该文件由 `/tmp/qa-market.mjs` 忠实解析后落成 JSON；原始 YAML 保留在 `/tmp/market-entry.raw.yml`。解析器做了两道保真断言：① 全部行被消费（行数覆盖 `consumed.size === lines.length`）；② 每个解析出的标量都能在原始 YAML 中逐字找到。否则直接抛错，不会“静默丢字段”。

## 2. 元数据逐项核对（package.json ↔ 真实仓库）

| 字段 | 值 | 证据 | 结论 |
|---|---|---|---|
| `name` | `dsh-auto-team` | `npm view` → 404（未占用）；市场条目 `name` 尾部同 slug | ✅ |
| `version` | `0.2.25` | semver 合法；`npm view dsh-auto-team version` = 404 → 该版本从未发布 | ✅ |
| `description` | 中文一句话（队长/角色/记忆/开关） | 与市场 `description.zh` 语义一致，仅「队长 vs 领队」用词差（§8） | ⚠️ WARN |
| `repository.type` | `git` | npm 规范值 | ✅ |
| `repository.url` | `git+https://github.com/maliang/dsh-auto-team.git` | 去掉 `git+`/`.git` 后 = `https://github.com/maliang/dsh-auto-team` = C1 的 `url` = C2 的 remote（SSH 同仓库） | ✅ |
| `repository.directory` | `""` | 单包仓库无需该字段；空串被 npm 接受，`npm pack`/`publish --dry-run` 无告警 | ✅（冗余，见 §8） |
| `homepage` | `https://github.com/maliang/dsh-auto-team#readme` | 仓库根 `README.md` 存在（14302 B，`gh api …/contents/README.md`），`#readme` 锚有效 | ✅ |
| `bugs.url` | `https://github.com/maliang/dsh-auto-team/issues` | 仓库 `has_issues: true`（C3），issues 页面可访问 | ✅ |
| `publishConfig.access` | `public` | dry-run 输出 `Publishing to https://registry.npmjs.org/ with tag latest and public access (dry-run)` 即该字段生效 | ✅ |
| `keywords` | 含 `agent-team`、`orchestration`（t1 新增），共 7 个 | `git diff package.json` 仅此两行新增 + 4 个元数据块；未动 version/files/engines/exports/main/scripts | ✅ |
| `main` / `exports` / `engines` / `files` | 未改动 | 同上 diff 范围 | ✅ |
| `license` | `MIT` | 未改动；`LICENSE` 随包发布 | ✅ |

t1 改动范围核实：`git diff --stat` = `package.json | 16 +++++++++++++++-`（15 增 1 删），与任务授权「只加 4 个字段 + 2 个 keyword」完全一致，未越界。

## 3. 市场条目 YAML 原文要点

来源：`https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/data/plugins/maliang__dsh-auto-team.yml`（960 B）

```yaml
url: https://github.com/maliang/dsh-auto-team
name: maliang/dsh-auto-team
category: workflow
description:
  en: 'Turns the current session into a team lead: … 11 built-in roles …'
  zh: '把当前会话变成领队：… 11 个内置角色 …'
```

## 4. 市场条目校验（按市场仓库自己的规则，不靠肉眼）

规则来源（`awesome-dsh-plugin/awesome-dsh-plugin`）：
- `scripts/lib/entries.mjs:166` — 条目允许键集合 `url/name/category/description/icon/tarball/file`（未知字段拒绝）
- `scripts/lib/entries.mjs:194` — `name` 若写成 `owner/repo`，必须与 `url` 的 owner/repo 完全一致
- `scripts/lib/entries.mjs:209` — `category` 必须 ∈ `CAT_IDS`（`entries.mjs:27`，含 `workflow`）
- `scripts/lib/entries.mjs:213-221` — `description.en` 必填、不得为空、不得含换行；`description.zh` 可有可无但非空
- `scripts/lib/entries.mjs:~190` — 文件名必须 = `slugFor(url)`，即 `maliang__dsh-auto-team.yml`

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| M1 | 键集合 ⊆ 市场允许键 | PASS | `url,name,category,description` |
| M2 | `url` 为 `https://github.com/owner/repo` | PASS | `https://github.com/maliang/dsh-auto-team` |
| M3 | `url` == package.json `repository.url`（去 `git+`/`.git`） | PASS | 两侧均为 `https://github.com/maliang/dsh-auto-team` |
| M4 | 文件名 == `slugFor(url).yml` | PASS | `maliang__dsh-auto-team.yml` |
| M5 | `name` == url 的 owner/repo | PASS | `maliang/dsh-auto-team` |
| M6 | `category` ∈ CAT_IDS | PASS | `workflow` ∈ 23 个类别 |
| M7 | `description` 含 `en` 且无超出 `en,zh` 的 locale | PASS | `en,zh` |
| M8 | `description.en` 非空单行 | PASS | 462 字符 |
| M9 | `description.zh` 非空单行 | PASS | 144 字符 |
| M10 | 包名 = 仓库 slug 尾 | PASS | `dsh-auto-team` |
| M11 | `version` 是 semver | PASS | `0.2.25` |
| M12 | 市场 en 声称「11 built-in roles」与代码一致 | PASS | `src/host/roles/builtin.ts:323` 起的 `BUILTIN_ROLES` 恰 11 个 id（pm/architect/dev/qa/docs/reviewer/frontend/backend/designer/devops/security） |
| M13 | 市场 en 声称「每个角色可绑定自己的 provider/model/reasoning effort」 | PASS | 角色对象含 `model{provider,model,reasoningEffort}`（`auto_team_role` schema 可证） |
| M14 | 市场 zh 与 package description 的团队称谓一致 | **WARN** | package=「队长」，market=「领队」（§8） |

结论：市场条目在**结构/链路/类别**上与 package.json 完全自洽；唯一偏差是中文称谓用词。

## 5. pack 清单（`npm pack --dry-run --json`，退出码 0）

`files` 字段：`["lib","cordis.patch.yml","README.md","locale/*.json"]`

| 文件 | 字节 | 来源 |
|---|---:|---|
| `LICENSE` | 1064 | npm 自动包含（不在 files 内，规范行为） |
| `README.md` | 14302 | files |
| `README.en.md` | 16108 | npm 自动包含 README 变体 |
| `cordis.patch.yml` | 646 | files |
| `lib/client.js` | 667191 | files |
| `lib/index.js` | 770477 | files |
| `locale/en.json` | 264 | files (glob) |
| `locale/zh.json` | 283 | files (glob) |
| `package.json` | 3010 | npm 自动包含 |
| **合计** | **9 文件** | 打包后 437329 B（437.3 kB），解包 1473345 B（1.5 MB） |

禁止路径检查（脚本断言，命中即 exit 1）：`/^(src|test|tests|docs|logs)\//`、`/\.env/`、`*.map` → **命中 0 条**（`BAD=[]`）。

说明：`lib/index.js` 770 kB 偏大，但属既有产物形态，非本次元数据改动引入；若要瘦身需另开需求。

## 6. `npm publish --dry-run --loglevel verbose` 输出尾部（退出码 0）

```
npm notice name: dsh-auto-team
npm notice version: 0.2.25
npm notice filename: dsh-auto-team-0.2.25.tgz
npm notice package size: 437.3 kB
npm notice unpacked size: 1.5 MB
npm notice shasum: e19d931234d363e68d225489e27bed50119655c2
npm notice integrity: sha512-RTfFNOgEYw6yM[...]6tOccyZJjJUnw==
npm notice total files: 9
npm notice
npm warn publish This command requires you to be logged in to https://registry.npmjs.org/ (dry-run)
npm http fetch GET 404 https://registry.npmjs.org/dsh-auto-team 834ms (cache skip)
npm http fetch GET 404 https://registry.npmjs.org/dsh-auto-team 142ms (cache skip)
npm notice Publishing to https://registry.npmjs.org/ with tag latest and public access (dry-run)
+ dsh-auto-team@0.2.25
npm verbose cwd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
npm verbose os Darwin 27.0.0
npm verbose node v26.11.1
npm verbose npm  v11.20.0
npm verbose exit 0
npm info ok
```

关键读数：**total files 9**、**package size 437.3 kB**、`tag latest`、`public access`、registry 两次 404（包名未被占用、该版本从未发布）。完整日志：`/tmp/publish-dryrun.log`。

## 7. 阻塞点（3 条，均为「本机无 npm 凭据」的直接后果）

| # | 阻塞点 | 证据（已实测） | 解除方式（需用户操作） |
|---|---|---|---|
| B1 | 本机未登录 npm，Agent 无法执行 `npm publish` | `npm whoami` → 退出码 1，`npm error code ENEEDAUTH / need auth`；`~/.npmrc` 不存在（`ls: No such file or directory`） | 用户执行 `npm login`（浏览器 OAuth 或 `npm adduser`），完成后 `npm whoami` 应输出用户名 |
| B2 | 无环境变量 token，非交互发布无凭据可用 | `NPM_TOKEN=unset`、`NODE_AUTH_TOKEN=unset`；`~/.npmrc` 中无 `_authToken` | 二选一：① 用户本机 `npm login` 后由用户在终端执行 `npm publish`；② 用户在 registry.npmjs.org 建 **Granular Access Token**（publish 权限、建议勾选 bypass 2FA），以 `NPM_TOKEN` 注入 `~/.npmrc` 后再发布 |
| B3 | 账号若启用 2FA，publish 还需 OTP；且**首次发布不可撤销**（版本号公开占用、unpublish 仅限 72h 内且会留欠账） | dry-run 的 `npm warn publish This command requires you to be logged in` 只提示登录；`npm view` 404 说明这是首次发布 | 由用户执行发布（输入 OTP），或用 bypass-2FA 的 automation/granular token 跑 `npm publish`；**Agent 不得代替执行真实 publish** |

补充事实（供用户判断）：包名 `dsh-auto-team` 在 registry 上 404 → 名称可用，但一旦发布即公开占名；本次为 scoped=false 的公开包（`access: public` 已生效）。

## 8. 发布后需要人工确认的事项

1. **npm 页面元数据**：`https://www.npmjs.com/package/dsh-auto-team` 的 Repository / Homepage / Bugs 三个链接分别指向 `…/maliang/dsh-auto-team`、`…#readme`、`…/issues`；页面版本显示 0.2.25。
2. **回读 registry**：`npm view dsh-auto-team version dist-tags repository.url homepage bugs.url` 与本地一致（`dist-tags.latest=0.2.25`）。
3. **tarball 内容**：`npm pack dsh-auto-team@0.2.25 --dry-run` 或从 npm 页「Code」页签确认仍为 9 文件、含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml`、两份 locale，且**无** `src/`。
4. **README 渲染**：npm 页面 README 正文正常（中英双份随包，`README.en.md` 会被 npm 展示为 README 变体）。
5. **市场目录出现版本号**：市场条目当前只有 `url/name/category/description`，**version 不在条目里**。市场站点按 `data/npm-map.json` 缓存显示 npm 版本，该缓存由 `scripts/probe-npm.mjs` 生成——它校验「registry 上包的 `repository` 指回同一 GitHub 仓库」才建立映射（`probe-npm.mjs:8-16`）。因此：**发布后必须等市场仓库下一次 build/probe（next build）才会出现 version 0.2.25 与安装命令**，不是发布即生效；若市场站点长时间无版本，检查 npm 包的 `repository` 字段是否被 npm 正常收录（`npm view dsh-auto-team repository.url`）。
6. **市场条目中文用词**：`description.zh` 用「领队」，package.json 用「队长」。市场文件在第三方仓库，统一需单独 PR；建议文案统一为「队长」（产品内部口径）。
7. **仓库收尾**：`package.json` 当前为未提交修改（`git status` M）。发布前需 `git commit`（队长决定版本与提交策略），并同步 AGENTS.md 变更记录；发布后建议 `git tag v0.2.25` 推送。

## 9. 未验证项（不得当作已通过）

| 项 | 状态 | 原因 / 建议 |
|---|---|---|
| `lib/` 与当前 `src/` 同源 | **未验证** | 本次禁止改产物，未跑 `pnpm build`。发布前建议 `pnpm build && git status --porcelain`（应无输出；有输出说明入库产物过期，必须先提交构建结果） |
| 真实装包/真机加载 | **未验证** | 需发布后 `pnpm add dsh-auto-team` 到 profile 并验证面板与工具；属发布后验收 |
| 市场站点真实渲染 | **未验证** | 只按上游脚本规则做静态校验，未跑市场仓库 `build-site.mjs` / `next build` |
| npm 账号对包名的发布权限 | **未验证** | 未登录无凭据，无法确认用户名/组织权限与 2FA 状态 |
| dry-run 未覆盖网络级失败 | 说明 | dry-run 只证明打包与元数据合法；registry 401/403/429、2FA 拒绝等只在真实发布暴露 |

## 10. 可接受偏差

| 偏差 | 影响 | 处理 |
|---|---|---|
| 市场 zh「领队」vs package「队长」 | 语义等价，检索/链接不受影响 | 不阻塞发布；建议市场条目下次修改时统一（§8-6） |
| `repository.directory: ""` 空串 | 单包仓库冗余字段，npm 接受 | 可保留；若追求整洁可删（不影响 market 映射规则） |
| `README.en.md`、`LICENSE` 未在 `files` 却被打包 | npm 自动包含 LICENSE/README 变体，非泄漏 | 无需处理 |
| `description.en` 462 字符 | 市场规则无长度上限，仅要求单行 | 无需处理 |

## 11. 一键复验（任何人可重跑）

```bash
cd /Users/maliang/Documents/develop/maliang/dsh-plugin/dsh-auto-team
gh repo view maliang/dsh-auto-team --json name,url
gh api repos/awesome-dsh-plugin/awesome-dsh-plugin/contents/data/plugins/maliang__dsh-auto-team.yml --jq .content | base64 -d > /tmp/market-entry.raw.yml
node /tmp/qa-market.mjs            # 13/14 PASS + WARN；同时生成 /tmp/market-entry.json
npm publish --dry-run --loglevel verbose 2>&1 | tail -20
node -e "const j=require('/tmp/pack-qa.json');const f=j[0].files.map(x=>x.path);const bad=f.filter(p=>/(^|\/)(src|test|tests|docs|logs)\//.test(p)||/(^|\/)\.env/.test(p));console.log(f.length,'files; BAD=',bad)"
```

验收门禁（t2 任务卡原样）：

```bash
test -s docs/teamflow/2026-12-08-r68-npm-metadata/RELEASE-CHECK.md \
&& grep -c 'dsh-auto-team' docs/teamflow/2026-12-08-r68-npm-metadata/RELEASE-CHECK.md \
&& node -e "const fs=require('fs');const j=JSON.parse(fs.readFileSync('/tmp/market-entry.json','utf8').toString());const p=require('./package.json');const en=j.description.en;const same=p.name==='dsh-auto-team'&&j.url.includes('github.com/maliang/dsh-auto-team');console.log('entry-url-ok',same,'| desc-match',en.slice(0,40)===p.description.slice(0,0)+en.slice(0,40));if(!same)process.exit(1)"
```

## 12. 附：本次产出的临时文件

| 路径 | 内容 |
|---|---|
| `/tmp/market-entry.raw.yml` | 上游市场条目原始 YAML（960 B，`gh api … base64 -d`） |
| `/tmp/market-entry.json` | 忠实解析后的 JSON（门禁用），字段 `url/name/category/description` |
| `/tmp/qa-market.mjs` | 校验脚本：YAML 解析保真断言 + 14 条市场规则检查 |
| `/tmp/publish-dryrun.log` | `npm publish --dry-run --loglevel verbose` 完整日志 |
| `/tmp/pack-qa.json` | `npm pack --dry-run --json` 输出（逐文件大小） |
