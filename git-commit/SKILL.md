---
name: git-commit
description: 强制执行统一的 Git 提交规范。任何 git commit 之前必须加载本技能：提交信息固定为 Conventional Commits 格式（<type>(<scope>): 中文描述 + 空行 + 1-4 条 "- " 要点正文），并且必须按改动主题分批、尽可能多 commit，不许把所有改动塞进一个提交。Use when the user asks to commit code, 提交代码, 写 commit message, 分批提交, or whenever a git commit is about to be created — 不论项目、语言、仓库，一律按本规范执行。
license: MIT
metadata:
  author: pearno
  version: "1.0.0"
---

# Git 提交规范(git-commit)

**本规范适用于每一次 `git commit`。** 格式、分批、分组顺序、兜底全部由本文件固定,不因项目、语言、仓库而异。自包含,不依赖任何外部工具或目录。

---

## 1. 消息格式:Conventional Commits + 中文要点正文

第一行(标题行):

```
<type>(<scope>): <简短描述>
```

- `type` 必须从枚举中选一个,准确反映改动性质:
  `feat`(新功能)/ `fix`(修复)/ `refactor`(重构)/ `perf`(性能)/
  `style`(格式)/ `docs`(文档)/ `test`(测试)/ `build`(构建)/
  `ci`(流水线)/ `chore`(杂务)
- `scope`:本次改动的核心模块,英文小写(如 `platform` / `api` / `auth` / `video`)。
  无明确模块时省略括号,写成 `<type>: <描述>`。
- 描述:简短准确,**不超过 50 字,不加句号**。
- 描述与正文默认中文;若目标仓库既有提交历史明显使用其他语言,跟随该语言,但同一仓库内保持一致。

第二行空行,之后是正文:

- 用要点列出,**1 到 4 条,每条以 `- ` 开头**。
- 每条说明**改了什么、为什么改**;结合最近提交历史保持上下文连贯,但不冗长、不凑数。
- 正文是要点,不是散文,不是变更日志的复制。

只输出消息本身:不加解释、不加 markdown 代码块、不用反引号。

标准示例:

```
feat(auth): 增加令牌刷新失败后的自动重登

- 刷新接口返回 401 时清除本地会话并跳转登录页
- 补充重登流程的单元测试
```

无 scope 示例:

```
docs: 补充部署文档的环境变量说明

- 列出必需与可选的配置项及默认值
```

---

## 2. 分批提交(强制)

一次改动涉及多个主题时,**必须分批提交**。把所有改动塞进一个 `git commit` 是违规交付。

- 按改动主题把文件划成若干逻辑组,**一组一个独立提交**。
- **尽可能多 commit,不许偏少**:判不准时倾向拆细;但同一个内聚主题不许为了凑数硬拆,也绝不把无关主题硬塞进同一组。
- 组数由改动的实际内容决定,**不设上限也不设下限**。
- 每个文件恰好属于一组:**不遗漏、不重复**,登记时路径逐字一致。

一次改动只有一个主题时,单个提交正确;判断标准是"能否用一句话概括且不含'和'",不是提交数量本身。

---

## 3. 分组约束

同一个逻辑改动必须同组,拆开会让中间状态的代码树失效:

- 重命名的**旧路径与新路径**(绝不拆成 delete + add 两个提交)
- 新文件与它的**导出 / 注册 / 测试**
- 接口定义与它的**调用方**
- 配置项与**读取它的代码**

**依赖顺序强制**:被依赖的改动在前,依赖它的改动在后。每一个提交之后,代码树都必须能正常工作。

---

## 4. 执行流程(逐组落地)

1. **枚举改动**:`git diff --cached --name-status -M` 与 `--numstat -M` 拿状态、增删行数与 rename 旧路径;`git status --porcelain` 兜底未暂存/未跟踪文件。
2. **分组**:按 §2 与 §3 产出 `{title, files[]}` 列表(标题是中文短语,不是提交信息)。
3. **逐组提交**,每组三步:
   - `git reset -q` 清空暂存区(不触碰工作区)
   - 只 `git add` 本组文件;文件多时用
     `git add -A --pathspec-from-file=- --pathspec-file-nul`,路径从 stdin 以 `\0` 分隔传入,避免 ARG_MAX
   - `git commit -F -`,提交信息从 stdin 读入(不经 shell 转义)
4. **跳过空组**:提交前 `git diff --cached --name-only -z` 确认该组仍有实际差异,无差异则跳过并记录。
5. **收尾兜底**:全部组提交完后 `git status --porcelain -z` 仍有改动 → `git add -A` 补一个收尾提交(格式同上)。
6. **推送**:需要推送时 `git push`;分支无上游时对 stderr 匹配 `no upstream|set-upstream|has no upstream`,改跑 `git push -u origin <当前分支>`。推送失败重试一次,已落地提交保留,不自动回滚。
7. **失败处理**:某组提交失败且前面已创建提交 → 报告已创建的条数;回滚用 `git reset --soft <起始 SHA>`(原本无提交则 `git update-ref -d HEAD` + `git reset -q`),改动全部留在暂存区/工作区,绝不丢失。

提交信息不落盘成临时文件,统一 stdin 传递;不要用 `-m` 拼接多行正文(空行与特殊字符会被 shell 吃掉)。

---

## 5. 反例(见到就重写)

- `update code` / `fix bug` / `修改` —— 无 type、无描述
- 一个提交塞进 30 个互不相关的文件 —— 违反 §2
- rename 被拆成两个提交,或新文件与它的注册/测试分家 —— 违反 §3
- 正文长篇散文、复制粘贴 diff、超过 4 条要点 —— 违反 §1
- 依赖方先于被依赖方提交,中间提交编译不过 —— 违反 §3 依赖顺序
- 标题带句号、超过 50 字、scope 用中文 —— 违反 §1

---

## 6. 一次完整分批样例

改动:新增登录接口 + 修复日志级别 + 更新 CI 配置 + 依赖升级。

```text
$ git reset -q && git add -A --pathspec-from-file=- --pathspec-file-nul  # src/auth/login.py src/auth/__init__.py
$ git commit -F -
feat(auth): 新增登录接口

- 提供账号密码登录与会话签发
- 导出登录服务并注册路由

$ git reset -q && git add -A --pathspec-from-file=- --pathspec-file-nul  # src/log.py
$ git commit -F -
fix(log): 修复错误日志被静默降级为 info 的问题

- 按异常对象恢复 error 级别输出

$ git reset -q && git add -A --pathspec-from-file=- --pathspec-file-nul  # .github/workflows/ci.yml
$ git commit -F -
ci: 补充 Python 3.12 测试矩阵

- 增加 3.12 到 CI 矩阵并固定缓存键

$ git reset -q && git add -A --pathspec-from-file=- --pathspec-file-nul  # requirements.txt
$ git commit -F -
build(deps): 升级请求库到最新稳定版

- 同步锁定文件,消除已知漏洞告警

$ git push -u origin <branch>   # 无上游时
```

四个主题 → 四个提交,依赖顺序由前到后,每个提交后的代码树都可用。
