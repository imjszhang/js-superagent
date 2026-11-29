# Codex 适配器

当前执行路径是 Codex app-server，通过与 DSH SDK 相同的 Harness 注册表和结构化报告合同接入。CLI/SDK 工单操作不变。包不包含 Codex 本身，也不依赖 js-agent-runtime；需要用户安装并登录原生 Codex。

## 使用

```sh
js-superagent init --driver codex-app-server
js-superagent doctor --driver codex-app-server
js-superagent submit "修复测试失败并报告验证结果"
js-superagent run
js-superagent show <ticket-id>
js-superagent reply <ticket-id> "对具体问题的回答"
js-superagent run
```

SDK 使用 `createProjectAgent({projectRoot, execution:{driver:'codex-app-server'}})`。`createCodexAppServerDriver()` 是适配器工厂，不再通过 `createProjectAgent({driver})` 绕过注册表。配置与自定义适配器入口见 [Harness 接入](harnesses.md)。

### 会话启动超时

`thread/start` 和 `thread/resume` 可能包含模型预热，使用独立的 `startupTimeoutMs`，默认 120000 毫秒，可配置为 100–3600000 的整数。其他 RPC（包括 `initialize`、`config/read`、`turn/start` 和 `turn/steer`）仍限制为 30 秒。所有等待都受原有 `timeoutMs` 总执行时限与取消信号约束；增加启动预算不会延长整个回合，也不会自动重试失败请求。

通过 `executor set <JSON文件> <revision>` 保存 Worker 配置，例如：

```json
{"driver":"codex-app-server","timeoutMs":600000,"startupTimeoutMs":180000}
```

协调者单独通过 `coordinator set <JSON文件> <revision>` 配置：

```json
{"assessor":{"driver":"codex-app-server","timeoutMs":240000,"startupTimeoutMs":180000}}
```

修改时保留部署现有的 `executable`、模型和工具设置，并按现有停止与修订检查流程保存。旧 Worker 工单仍固定其执行配置；确需采用新设置时先检查原生执行、作业和交付，再通过显式 `session replace` 选择 `adoptCurrentSettings:true`，保留历史与原授权。启动超时不证明业务已执行，也不证明业务没有副作用，须分别核对会话和业务回执。

本改动通过本地 JSON-RPC 子进程验证超过 30 秒的启动／恢复、普通 RPC 仍超时、较短启动预算、总时限与取消后的进程清理；这些受控测试不等于真实模型或飞书接单验收。

## 执行与恢复

Worker、子任务和协调者复用 app-server 连接管理。Worker 在工单工作区执行；协调者使用只读角色处理有限上下文，不继承 Worker 的修改权限。宿主统一负责工单、授权、验证和交付。

保存原生会话 ID 后，后续轮次使用该 ID 恢复，不使用“最近会话”，也不因失败静默新建会话。运行中反馈的入队、原生接收与模型确认分别记录；不能把写入数据库等同于已经读取。

进程必须在任务交付前登记，取消及超时后等待所属进程退出再结算。`stop()` 中断当前执行，`cancel()` 撤回工单授权；未知结果须检查后再恢复，不自动重放外部操作。该机制不是 OS 容器安全边界。

## 旧 exec 配置

`codex`（exec）、旧 `createCodexDriver()` 和直接 Driver 注入已退出当前执行路径。旧工单和会话 ID 保留可读。通过 `executor status` 查看迁移提示，明确保存 app-server 配置；旧任务若需要更换会话，使用 `session replace`，不把连接方式变更冒充原生续作。后台不会随迁移查询启动。

## 验证记录

[phase3-acceptance.json](phase3-acceptance.json) 记录旧 exec 的历史真实验收，不能作为本轮 app-server 改造的验证结论。当前验收范围见 [实施状态](implementation-status.md)；W0 只执行适配器、迁移和受影响入口的定向检查，未运行的真实模型场景单独说明。
