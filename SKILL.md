---
name: codex-bridge
description: 启动并长期维护命名的 Codex CLI 持久会话（如 codex1），附带实时 HTML 监控页面（展示发送内容、思考链、工具调用、双格式 KaTeX 公式、插话打断 Steer 与 cc-switch 自动重载）。当用户显式调用 @codex-bridge 或要求启用时使用。
disable-model-invocation: true
metadata:
  opencode/autoinvoke: false
---

# Codex Bridge（持久 Codex 会话 + 实时 HTML 监控）

> **共用与同步约定**：OpenCode 和 AGY 共用同一份 Skill（唯一源目录为 `~/.agents/skills/codex-bridge`，两端通过软链接共享）。后续如对脚本、网页或说明有任何改进，直接修改该目录即可，并确保两端（以及 GitHub 仓库）同步更新。

## 核心能力（开箱即用）
本 Skill 自带零外部 npm 依赖的后台桥接服务与实时监控页面：
- **底层机制**：托管 `codex app-server --stdio` 持久线程，按实例名持久化状态（`state.json`、`turns.json`、`events.jsonl`）。
- **实时 Web UI**：原生页面滚动、选区保护、一键复制、内置离线 KaTeX（兼容 `\[...\]`/`\(...\)` 与 `$$...$$`/`$...$` 且防美元货币误伤）、中途插话打断（Steer）与原始 JSON-RPC 事件流。
- **配置热适配**：自动读取 `~/.codex/config.toml` 当前激活的模型与 Provider，并监听 `~/.codex/config.toml` 与 `auth.json`（兼容 `cc-switch` 切号自动重载）。

## 常用工具命令
脚本路径：`~/.agents/skills/codex-bridge/scripts/codex-bridge.sh`

```bash
# 1. 启动持久会话 + HTML 实时监控（多实例换 --name 和 --port，如 47821 / 47822）
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh start \
  --name codex1 \
  --port 47821 \
  --cwd "$(pwd)" \
  --model gpt-6.3-astra \
  --effort high

# 2. 查看状态 / 健康检查
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh status --port 47821

# 3. 发送消息（若当前正在输出，会自动作为中途插话 Steer 注入）
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh send --port 47821 --sender "Agent -> codex1" "你的消息"
# 也支持 stdin 管道发送长文本：
cat prompt.txt | ~/.agents/skills/codex-bridge/scripts/codex-bridge.sh send --port 47821 -

# 4. 读取最新输出 / 切换模型档位 / 中断 / 重载 / 关闭
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh last --port 47821
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh config --port 47821 --model gpt-6.3-astra --effort high
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh interrupt --port 47821
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh restart --port 47821
~/.agents/skills/codex-bridge/scripts/codex-bridge.sh stop --port 47821
```

## 协作约束（务必遵守）
1. **严格转达原则**：当用户以 `codex1：`（或对应实例名前缀）发指令时，只精确补全完整句子并原样发送，**不要擅自替用户添加未表达的要求或自作主张发送消息**。
2. **先开页面再协作**：启动后把监控地址 `http://127.0.0.1:<PORT>` 告知用户（若当前环境支持内置浏览器，顺手帮用户打开），确保用户实时可见发送内容、工具链与输出。
3. **跨 Provider 切号提示**：Codex 不允许对已存在的旧线程跨 Provider（如 `custom` ↔ `openai`）执行 `thread/resume`，遇此情况服务会自动在新 Provider 上创建干净线程，需如实告知用户上下文已切换。
4. **认证异常排查**：若出现 `401 Unauthorized`，优先执行 `codex login status` 检查 `~/.codex/auth.json` 是否缺失或未登录。
