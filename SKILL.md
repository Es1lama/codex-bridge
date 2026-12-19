---
name: codex-bridge
description: 启动和维护具名的 Codex CLI 持久会话。人和其他 Agent 可以在同一会话里发送 prompt、查看回复和工具调用、实时插话及中断。用户显式调用 codex-bridge 或要求启用时使用。
disable-model-invocation: true
metadata:
  opencode/autoinvoke: false
---

# Codex Bridge（持久 Codex 会话 + 实时 HTML 监控）

> **共用与同步约定**：OpenCode 和 AGY 共用同一份 Skill（唯一源目录为 `~/.agents/skills/codex-bridge`，两端通过软链接共享）。后续如对脚本、网页或说明有任何改进，直接修改该目录即可。本机两端同时生效。向 GitHub 发布需用户明确要求。

## 接手已有会话

先读用户最近几轮原话，再查对应实例的 status、最后回复和 turns.json。按实际 threadId 判断，旧端口、相同实例名和页面标题都可能指向另一个会话。已收到的材料不重发。失败或超时先查回执，不能默认没发出去。保留用户决定的范围和顺序，别替用户加任务、挑选几句当全文，或把推测写成已确认。缺附件就说明具体缺哪一份。

Bridge 将当前实例目录绑定到一个 Codex 线程 ID。接入旧线程时在 `start` 显式传 `--thread "$THREAD"`，后续也可以在 `send`、`last` 和 `restart` 传同一 ID 来校验目标。绑定保存在 `state.json`。恢复失败时，查看 `status` 的 `lastError`，保留原线程 ID，待配置或认证恢复后再重试。

OpenCode 转达可直接选择本机数据库的用户消息序号。先预览，再用完全相同参数加 --send。默认拒绝插话、错线程、整条重复和带未核实附件的消息。可用 --note 单独附上自己的观察，明确是谁的判断。没有用户授权就不附加意见。核实回执后说清发给谁、对方收到什么、事情做到哪一步。说话先举具体例子，说清它影响什么决定。

```bash
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh relay --port "$PORT" --thread "$THREAD" --session "$SESSION" --seq 5 9
```

## 网页阅读和文件链接

- 右上角「外观」可切换柔和、护眼、软萌、深色、魔女之旅、赛马娘、软萌萝莉、猫娘八种主题，并调整字号、行距和内容宽度上限。场景插画在本地加载，点图放大。设置保存在当前浏览器的本站点。
- 拖动桌面两侧栏分隔线或输入框上边缘调整大小，也可选中分隔线用方向键调整，双击恢复。窄屏下两侧栏改用抽屉。「…」包含工具、原始事件、重试、重载及连接信息。
- 回复中引用项目文件时用 Markdown 链接，例如 `[讨论稿](</绝对路径/讨论稿 (2).html>)`。本机可预览已链接的独立 HTML、PDF、常见图片与文本，下载常用办公文档。范围限于会话工作目录及实例所在的 `.codex-bridge` 项目，不含隐藏文件和目录。手机配对页只复制路径。移动或撤回文件后，原链接会失效。

## 手机远程使用

手机页只接指定线程。临时转发须用户授权。运行 `python3 scripts/connect.py "$PRIVATE_DIR"`，传入保存证书和房间配置的私有目录，最长运行 24 小时。手机端复用桌面会话界面。Mac 授权后，历史消息、工具输出、实时事件和操作仅限已配对手机及配置中的线程。管理页和本机 Bridge 端口留在 Mac。

私有目录放置 `cert.pem`、`key.pem` 和 `config.json`。证书须覆盖手机用来访问的主机名。配置填写以下字段：

- `host` 是手机访问的 HTTPS 主机和端口，例如 `relay.example:48443`，省略协议。
- `node` 是 Mac 上 Node.js 的绝对路径，`alias` 是已配好主机密钥和登录凭据的 SSH 中继别名。中继需要 Python 3。
- `port`、`reviewPort` 是 Mac 上分别供 HTTPS 服务和配对管理页使用的空闲端口。
- `public` 是 SSH 中继上的公开 TLS 端口，`reverse` 是该中继用来接 SSH 反向转发的回环端口，两者都需要大于 1024。
- `expires` 是截止时间的 Unix 毫秒时间戳。 `rooms` 由若干 `{"name":"codex1","port":47821,"thread":"实际线程 ID"}` 对象组成，`thread` 从 Bridge 的 `status` 获取。

1. 在 Mac 打开 127.0.0.1 的 reviewPort 页面，手机扫码或输入页面上的地址。二维码只含地址，二维码组件不可用时可直接输入地址。自签证书须先核对指纹。
2. 手机点「开始配对」，在 Mac 输入手机显示的 8 位码，3 分钟内授权一次。只允许一台手机。此后同一浏览器可查看完整历史、公式、工具和原始事件，直接发送、插话、中断、重试和重载，使用各会话已有权限。手机顶部可横滑切换会话，点「…」展开操作菜单，切换会话会保留本页草稿。无需逐条回 Mac 确认。
3. 在 Mac 撤销或在手机解除配对，可以立即禁止后续访问。已交给 GPT 的工作会继续运行。服务重启、浏览器存储被清除或更换浏览器后须重新配对。SSH 短暂重连且 Mac 上的网页进程仍在时配对保留。

## 核心能力（开箱即用）
本 Skill 自带零外部 npm 依赖的后台桥接服务与实时监控页面：
- **底层机制**：托管 `codex app-server --stdio` 持久线程，按实例名持久化状态（`state.json`、`turns.json`、`events.jsonl`）。
- **实时 Web UI**：原生页面滚动、选区保护、一键复制、内置离线 KaTeX（兼容 `\[...\]`/`\(...\)` 与 `$$...$$`/`$...$` 且防美元货币误伤）、顶部栏实时切换模型/推理强度/`⚡ Fast`（priority 加速档）、中途插话打断（Steer）与原始 JSON-RPC 事件流。
- **配置热适配**：自动读取 `~/.codex/config.toml` 当前激活的模型与 Provider，并监听 `~/.codex/config.toml` 与 `auth.json`（兼容 `cc-switch` 切号自动重载）。

## 常用工具命令
脚本路径：`~/.agents/skills/codex-bridge/scripts/codex-bridge.sh`

```bash
# 1. 启动持久会话 + HTML 实时监控（多实例换 --name 和 --port，如 47821 / 47822）
# 支持 Fast 的模型可加 --fast，或用 --standard / --no-fast 切回标准档
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh start \
  --name codex1 \
  --port 47821 \
  --cwd "$(pwd)"

# 2. 查看状态 / 健康检查
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh status --port 47821

# 3. 发送消息（若当前正在输出，会自动作为中途插话 Steer 注入）
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh send --port 47821 --sender "Agent -> codex1" "你的消息"
# 也支持 stdin 管道发送长文本：
cat prompt.txt | ~/.agents/skills/codex-bridge/scripts/codex-bridge.sh send --port 47821 -

# 4. 读取最新输出 / 实时切换模型与加速档（已运行实例用 config 而不是重新 start）/ 中断 / 重载 / 关闭
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh last --port 47821
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh config --port 47821 --fast
# 切回标准速度档：--standard / --no-fast / --service-tier default；不带参数可查看当前配置
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh interrupt --port 47821
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh restart --port 47821
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh stop --port 47821
```

## 协作约束（务必遵守）
1. **严格转达原则**：当用户以 `codex1：`（或对应实例名前缀）发指令时，只精确补全完整句子并原样发送，**不要擅自替用户添加未表达的要求或自作主张发送消息**。
2. **先开页面再协作**：启动后把监控地址 `http://127.0.0.1:<PORT>` 告知用户（若当前环境支持内置浏览器，顺手帮用户打开），确保用户实时可见发送内容、工具链与输出。
3. **切号后无法恢复**：告知用户原线程 ID 和恢复失败的原因。恢复原 Provider 或认证后可以重试同一线程。另开线程时使用新的实例名和数据目录。
4. **认证异常排查**：若出现 `401 Unauthorized`，优先执行 `codex login status` 检查 `~/.codex/auth.json` 是否缺失或未登录。
