# 执行预算与清理边界

运行输入可携带 `deadlineAt?: string`（UTC ISO 时间）和 `timeoutMs?: number`。它不是新的项目配置或业务调度器。有效执行上限取绝对截止点和本轮局部上限的较早者；兼容旧 Harness 的 `timeoutMs`、`signal` 仍传入。耗尽返回 `EXECUTION_BUDGET_EXHAUSTED`，`failureKind: exhausted`、`retryable: false`，不当作可重试的传输超时。

| 入口 | 预算起点与继承 |
| --- | --- |
| 协调事件 | 使用首次认领的持久 `deadlineAt`；认领后的机器等待计入预算，自动重试不续期 |
| source candidate | 使用首次 `candidateDelivered` 后的 Eval 截止；暂停补偿和有限到期 requeue 沿用领域规则 |
| 普通 Worker | 取得机器执行资格后开始配置预算，业务排队和首次机器排队不扣 Worker 执行时间；同一输入的 before-start 重试不重置已经开始的预算 |
| recovery / child | 传递已有 recovery/job 截止；排队、准备、执行和续接不重新给满。过期后的 completed-result 只读 inspection 保留，不能启动新执行 |
| continuation | 可选绝对截止；缺省时从本次 inspector 开始计时 |
| DSH held resume | 本轮执行与既有 lease/preview 到期取较早上限；不延长已保存租约 |

机器准入在入队、每次获取槽、刚获得槽及共享身份探测前后检查预算。等待过期取消排队，已获得的空槽归还，模型不启动。单个等待者过期不取消其他调用共享的身份探测。父 Worker 等待 child 后重新取得槽也使用原执行预算。`run`、`assess`、`handleEvent`、`inspectContinuation`、`routeExplicit` 使用相同准入保护。

内置驱动通过内部实例元数据提供有效默认 timeout；即使旧配置省略该字段，取得资格后仍固定首次执行截止，before-start 重试只拿剩余时间。该元数据不写入持久配置、公开 capabilities 或 session 的 execution digest，不要求已有会话换绑。

bounded assessment/work-event 的上下文读取、格式修复、退避和下一轮模型都检查真实剩余时间。预算已尽不开始新的读取或重试。Codex 从 `run` 入口覆盖隔离预检，RPC 取自身上限与总剩余的较小值；DSH/Cursor 保留各自协议，版本探测也计入预算。配置校验需要的局部 timeout 下限不能延长绝对上限。只读 executable metadata probe 被取消后仍等待其 child close；这不表示一个已经提交的模型任务可以安全重放。

## 受管工具与任务阶段

0.17 起只有分阶段机制，删除 `limits.maxDurationMs` 及管理器创建时开始的共享调用窗口。管理器创建不消耗命令运行时间；在公共 MachineGuard 完成准入、确定本轮预算后，宿主绑定当前 run 的工具许可。绑定包含 run 身份、截止时间和取消信号，不接受模型传入。旧配置必须在停服后明确替换，执行入口拒绝旧字段，不提供 legacy 开关。

工具调用除当前许可外，仍核对授权、可信 profile、路径、数量、并发和深度。本轮完成、取消或过期后不能再启动工具；上一轮请求不能借用下一轮预算。首次调用发生在管理器创建超过 60 秒后，只要本轮仍有效就可以执行。

命令的 profile timeout 从进入命令启动阶段开始，包含进程启动和归属登记；活跃本轮仍受父执行期限和取消约束。子 Agent 从其任务启动开始计算自身总期限，涵盖工作区准备、准入、多轮续接和子孙任务。重试和续接不延长既有绝对期限。

`lifecycle: turn` 的工作随本轮清理；`assignment` 的普通任务仅在正常完成有效交接后进入后台收尾，受自身期限与 `limits.backgroundTimeoutMs` 共同约束，后者默认 1800000。重复检查不刷新收尾时钟；再次执行会关闭旧阶段的计时器。取消、真正超时和授权失效不会通过后台交接获得额外运行时间。

人工预览继续要求可信 profile、进程归属与监听端口验证；独立 `limits.maxPreviewTtlMs` 默认 1800000，显式续租和关闭沿用公开控制接口。普通任务不能自动变成人工预览。DSH 原生后台交接记录区分后台和预览阶段，沿用既有租约时不能延长其普通截止时间。

## 配置替换与部署

阶段作业配置最低采用 schema 17；当前执行和标准 upgrade 采用结果通知合同的 schema 18，旧写者拒绝新状态。配置替换通过停服后的 `getJobsSettings` / `configureJobs` 与准确 `expectedRevision` 完成；观察可使用 `openProjectObserver().readJobsSettings()`，不会初始化、执行或修改状态。删除旧字段，为后台收尾和预览分别选择明确上限；不能把“工具调用窗口”继续伪装成另一种总预算。既有预览上限不得因字段删除意外放宽。

旧任务、命令回执及租约仍是历史证据，不重写其期限或伪造成功。恢复只核对既有结果与进程归属，不重启历史命令。升级产生新输入或外发事实后，不可仅降级包或恢复旧数据库。消费者的业务队列和批处理周期不在该配置中。

## 及时结果和慢清理

协议终态与最终文本已经按时收到时，适配器记录内部 completion receipt，停止执行 timer，但不释放进程归属或执行槽。只有完整报告通过现有 schema/业务一致性校验，且受管清理确认结束后，才能返回成功。receipt 使用进程内 WeakMap 和内部回调，不能从模型 JSON、持久数据库或复制出来的业务对象伪造；它不改变报告字段。

receipt 只证明这一轮执行及时结束，不能延长下一次 read、repair、retry 或 defer。最终提交仍在当前时刻复核权限、来源、generation、材料、目标和读集；实际 `completedAt` 仍记录提交时间。没有受信 receipt 的自定义 Harness 返回值按照返回时刻检查，迟到值拒绝。取消和清理错误不能由 receipt 转为成功。

child 管理器的外层总计时器也遵守同一合同：当前 child turn 及时完成时暂停计时器，job 在清理结束前仍占容量、保持 running 且不通知完成；人工取消仍有效。已有队列中的下一轮及 host read 会恢复原 `record.deadlineAt`，不延长 child 总预算，预算已尽不再启动下一轮。

DSH 正常结束在 `shutdown` 前、Cursor 在有效终态后进入独立清理窗口；它包含关闭握手、`killGraceMs` 和额外 10 秒退出核查余量。该窗口耗尽会中止原生进程，仍等待 guardian/树退出和管道关闭，不以计时器到期假定清理成功。未知退出状态继续保留归属。Codex 保持其现有受管工具关闭和 guardian 停止链。DSH 有意 held/handoff/preview 不进入普通结束清理，仍由已授权租约、证据收集、关闭或 TTL 管理。

## 验证范围

离线测试覆盖过期不启动、队列时间、共享 ready 探测、父子槽位重取、before-start 重试、异步读耗尽、原生慢预检/版本探测、直接 SDK 截止、DSH held resume、及时结果跨慢清理和迟到结果拒绝。恢复、continuation、原有上下文与重试合同一并回归；夹具仅调用本地伪 executable，不调用真实模型或渠道。

本变更不修改消费者的业务队列、批次或处理频率。业务核心可独立运行，接入层继续通过公开合同使用组件，业务周期与执行预算分别管理。

DSH 启用工具桥的会话绑定已升为 bridgeVersion 2，每轮请求携带宿主分配的 runToken。旧桥会话不能自动换绑继续执行；需要通过现有显式会话更换流程处理，保留历史且不重放。DSH 活跃后台交接仅接受 v2 lease；历史 v1 记录仍用于只读核验，不能重新建立旧 owner。其他自定义 Harness 继续由各自适配器校验自己的 lease 合同。

## 工作结果重评

[工作结果上下文](work-event-context.md)使用事件与 generation 独立会话，但不会产生新的预算周期。扩读、格式纠错、相关事实变化后的自动重评沿原 deadline 和次数；权限撤回不是可重试 stale。schema 18 升级保留 pending 的期限与历史，completed/failed 不自动重跑。通知提交与 Outbox 交付分开，发送失败不重启原 Worker 或业务处理。
