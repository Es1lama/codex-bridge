# Codex Bridge

**让人和其他 Agent 一起操作同一个 Codex CLI 会话。** 你可以在浏览器里直接给 Codex 发消息、看回复，也可以让 Antigravity（AGY）、OpenCode 或任何能执行本地命令的 Agent 向同一线程发 prompt、查看进度、接着追问。大家看到的是同一份会话记录，Codex 保留前面的上下文。

## 为什么用它

- **把意图变成可执行的 prompt。** 描述目标和已有材料往往比写一条完整指令容易。可以先让 AGY 里的 Gemini 把要求整理成任务范围、执行步骤和验收条件，确认后交给 Codex。你也可以跳过这一步，直接在网页里输入。
- **执行到一半就能检查和纠偏。** Codex 有时会略过检查步骤、提前汇报完成，或者误读某个 Skill。人或其他 Agent 可以核对发出的 prompt、Codex 读过的文件、执行的命令和工具结果。例如输出质量变差时，让 Gemini 对照 Skill 原文和执行记录，定位哪条规则被理解错了，再把具体纠正发回同一线程。Codex 正在运行时可以插话，必要时也可以中断。
- **把 Codex 当作另一个 Agent 的子 Agent。** 主 Agent 可以把一个子任务分配给具名的 Codex 会话，通过命令读取结果、发现遗漏后补发指令，再汇总结果。你可以打开同一个会话查看执行过程并随时加入。

## 安装

需要已登录的 Codex CLI（支持 `codex app-server`）、Node.js 18+、Python 3、Bash 和 curl。Bridge 使用本地 Codex 的配置，网页运行无需安装 npm 包。[Codex App Server 文档](https://learn.chatgpt.com/docs/app-server)

```bash
mkdir -p ~/.agents/skills
git clone https://github.com/Es1lama/codex-bridge.git ~/.agents/skills/codex-bridge
```

OpenCode 可以从 `~/.agents/skills` 读取这个 Skill。AGY 可以把入口链接到同一目录，已有入口可以先查看其指向。安装后在 Agent 里显式要求使用 `codex-bridge`，也可以直接运行脚本。[OpenCode Skill 文档](https://opencode.ai/docs/skills/#discovery)

```bash
mkdir -p ~/.gemini/config/skills ~/.gemini/antigravity-cli/skills
ln -s ~/.agents/skills/codex-bridge ~/.gemini/config/skills/codex-bridge
ln -s ~/.agents/skills/codex-bridge ~/.gemini/antigravity-cli/skills/codex-bridge
```

## 开始协作

在要交给 Codex 的项目目录运行：

```bash
bridge="$HOME/.agents/skills/codex-bridge/scripts/codex-bridge.sh"
"$bridge" start --name codex1 --port 47821 --cwd "$PWD"
```

每个 Bridge 实例绑定一个 Codex 线程 ID。首次启动时可以加 `--thread <ID>` 接入已有 Codex 会话，也可以让 Bridge 创建一条线程并保存其 ID。手动重启和配置变更都只尝试恢复同一线程。恢复失败时，实例会报错并保留绑定。另开会话时用新的实例名、数据目录和空闲端口。

打开 [本地监控页](http://127.0.0.1:47821/)，就可以直接发消息和查看 Codex 运行。让 AGY 或 OpenCode 接手时，把端口和 `status` 返回的 `threadId` 一起交给它，并让它为发送的消息标明来源：

```bash
"$bridge" status --port 47821
"$bridge" send --port 47821 --thread "$THREAD_ID" --sender "AGY" - < prompt.txt
"$bridge" last --port 47821 --thread "$THREAD_ID"
```

`status` 显示线程和运行状态，`last` 显示最近一轮的回复及状态。传入 `--thread` 时，如果端口对应的线程不同，命令会报错。需要完整记录时，可以读网页，或通过本机 `/api/state` 读取会话、通过 `/api/events` 订阅实时事件。用 `"$bridge" stop --port 47821` 关闭服务，之后可以用相同的项目目录和实例名启动并恢复线程。

## 界面与文件

「外观」提供八种主题。柔和、护眼、软萌、深色使用纯色界面。另四种主题以生活场景配色，插画保存在本地，点击即可放大。默认使用猫娘主题。

| 魔女之旅 · 旅店的地图 | 赛马娘 · 晨练之前 | 软萌萝莉 · 草莓工坊 | 猫娘 · 雨天读书 |
| --- | --- | --- | --- |
| ![在阁楼旅店摊开地图](scripts/vendor/bridge/witch.webp) | ![在赛场旁系鞋带](scripts/vendor/bridge/race.webp) | ![在厨房装饰草莓蛋糕](scripts/vendor/bridge/doll.webp) | ![在雨天窗边看书](scripts/vendor/bridge/cat.webp) |

设置字号、行距和内容宽度上限后，浏览器会自动记住选择。拖动桌面侧栏边缘或输入框上沿可以调节尺寸，也可以用方向键微调，双击恢复。窄屏使用抽屉，右上角「…」可展开工具及会话操作。

本机网页可打开回复中引用的项目文件，如 `[讨论稿](<outputs/讨论稿 (2).html>)`。相对路径从会话工作目录解析。可访问范围限于该工作目录和实例所在的 `.codex-bridge` 项目，排除隐藏目录、隐藏文件与指向范围外的链接。文本、图片、PDF、独立 HTML 在新标签页预览，常用办公文件按附件下载。HTML 在隔离环境中打开，引用外部脚本或相邻资源的网页可能显示不全。配对手机可复制本机路径。

从旧版更新时，请在会话空闲后用原参数停止并重新启动 Bridge 服务，刷新网页。网页内「重载/重启」只重启 Codex 子进程。

## 其他功能

- **实时监控**显示发出的 prompt、回复、Codex 提供的推理摘要、命令和工具输出、文件变更和原始事件。长会话支持分页、复制、离线 KaTeX 和子 Agent 活动分组。
- **会话控制**支持中途插话、中断、重试和重载。可以为后续轮次切换模型、推理强度和支持的速度档。Bridge 也会监听本机 Codex 的 Provider 和认证配置变化。
- **OpenCode 原文转达**可以从兼容的本地会话数据库里选择指定的用户消息，先预览，再发送给指定 Codex 线程。[查看转达命令](SKILL.md#接手已有会话)
- **手机访问**可选。通过限时 HTTPS 转发和本机配对访问指定线程。[查看手机使用方式](SKILL.md#手机远程使用)

会话记录默认保存在项目的 `.codex-bridge/<name>/`，其中可能包含 prompt、工具输出和项目数据。桌面接口监听本机回环地址。

## English summary

Codex Bridge gives humans and agents a shared, persistent Codex CLI thread. Type directly in the browser, let Gemini or another model draft a better prompt, or delegate work to Codex from OpenCode, AGY, or any agent with shell access. The live transcript makes it possible to see which instructions and tools Codex acted on, investigate skipped steps or misunderstood skills, and steer the same turn while it runs.
