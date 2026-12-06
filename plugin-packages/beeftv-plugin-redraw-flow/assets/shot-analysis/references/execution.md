# 执行参数

入口 `scripts/run.mjs` 接受一个 UTF-8 JSON 文件，或从 stdin 读取任务 JSON。`--preflight`、`--run`、`--local`、`--status`、`--publish` 覆盖任务中的 action；默认 preflight。

| 参数 | 含义 |
| --- | --- |
| canvasId + sourceNodeId | 本次画布及原片节点。每次动态读取，节点必须已有本地 video 资源。 |
| sourcePath | 不在画布中时的本地视频绝对路径，与 sourceNodeId 二选一。 |
| ruleNodeId | 可选的现有文本节点，读取当前 composerContent/prompt 和所选模型。 |
| prompt | 可选的本次完整规则，覆盖规则节点文本；默认读取 recognition-rules.md。 |
| model | `toonflow-text-渠道ID::模型ID`，读取现有渠道配置，不接收明文密钥。 |
| outputFolderId | 可选现有 frame 节点；不指定时为本次任务创建结果文件夹。 |
| outputDirectory | 可选的任务根目录；默认 references/runtime.json 的 runRoot。 |
| retryFailed | 是否补跑明确失败批次，默认 false。不会重提 uncertain 批次。 |
| taskDirectory | 可选的原任务目录，用原输入继续取回；默认升级不重跑已记录请求。画布自动沿用原片、规则与模型一致的原目录。 |
| action | preflight、local、run、status、publish。 |

仅做本地切镜的 local 不需要模型密钥。新任务的 run 使用 `sampled_asr`：所选视觉模型通过 OpenAI 兼容 chat/completions 接收 image_url 图片并返回 JSON；台词独立发送给 `audioRecognition` 配置的专用语音连接。视觉模型无需支持音频。专用语音使用 `openai-asr` 协议，只发送音频与语言选项，不发送图片、识别提示词、旧转写、JSON模式或思考参数。旧任务保持原有识别方法。

本机 `audioRecognition` 配置包含 `protocol: "openai-asr"`、`modelKey: "toonflow-text-渠道ID::语音模型ID"` 和可选 `language: "zh"`；沿用 providerSettings 中该渠道的凭据，不复制密钥。识别超时为五分钟；所有外层分组共用五个请求名额，画面和听写分别存档及恢复。

`references/runtime.json` 仅记录本机 CLI、媒体工具、工作区、现有模型配置文件位置与默认模型，不含密钥，不记录原片或节点ID。复制到其他机器时只需更新该文件。本机模型凭据始终从用户既有 providerSettings 读取。

默认 `recognitionMethod=sampled_asr`，每镜每个一秒区间选最靠近中点的真实帧，尾不足一秒和短镜也取帧。`framesPerRequest=8` 控制四宫格图片的小批传输；`audioSeconds=30` 控制专用听写目标片段长度，临近边界有实测低音量间隙时优先在那里分段，片段无重叠且连续覆盖整个主区间。低音量不等于无人声，无合适间隙时保留边界事实，不拼造缺字。`audioContextSeconds=4` 仅供旧 sampled_av 任务恢复使用。`targetSeconds=60`、`contextSeconds=2` 仅是外层镜头组织；长镜仍完整展示，内部图片与原声分小批。采样帧不能证明间隙中的完整动作、运镜或剪辑。

专用听写没有逐句时码或说话人时，原回包整体登记为一条片段听写，时间来自实际裁切范围，标记 `timing=segment`。不能将整段指定给同一角色、借用旧ASR时码，或把整段文字复制到每个镜头当作多次发声。逐镜结果引用同一片段，完整正文保留一次。未分析音乐、环境音、音效或语气时明确写未分析，不写无声。后续内容还原读取完整画面与原声记录，理解意思并校正有依据的明显错词，不增加节点。

识别默认 `concurrency=5`，所有外层分组共用五个请求名额，不按分组再各开五个。同一组仍先处理原声、再处理图片，不改变既有执行顺序。该设置不改变图片或视频生成并发。

新方法不增加模式或步骤。旧任务缺少方法标记时沿用原连续视频处理，成功结果保留；默认更新不覆盖旧任务或重提旧付费请求。每个图片和原声子批保存独立请求状态、逐次原响应与结果，严格检查正常结束、JSON、帧号覆盖、归属引用和时码。状态不明不自动重提，失败项只有明确重试才补跑。

脚本以原片内容哈希、完整规则、模型和切镜配置确定任务身份，保留 state.json、manifest.json、原请求回包、merged-result.json、完整逐镜音画描述.md 和 shots/。相同输入跨画布也可复用成功批次；不同原片或规则使用独立目录。任务期间有文件锁，避免并发重复提交。

status 使用返回的 taskDirectory 读取状态，例如 `{"action":"status","taskDirectory":"上次返回的真实任务路径"}`。重新回填使用原任务输入与 action=publish。实际识别停止后沿同一输入恢复，不重新建立另一套识别记录。

`run` 先检测切点、裁切带原声视频并回填画布，再开始识别；每个图片或原声子批成功就按原镜编号显示其真实内容。只有原声成功时也显示已有对白，不把未完成画面写成成功。恢复和 `publish` 从原响应重新汇总部分结果，不调用模型。`shotAnalysisInput.complete` 在中途保持 false，最终全部完成且回填成功才为 true。识别请求的批次仍保留跨镜上下文，显示用的一镜一段视频不改变原批次或切点。

连接前失败、已收到的 HTTP 拒绝和返回内容校验失败记为明确失败；请求已发出但未收到完整回包记为回执未知。HTTP 成功头已到达但正文中断仍为未知。逐次错误日志仅存错误类型、底层错误码、耗时和尝试次数，不保存地址、请求头或密钥。流程对明确失败使用正常重试预算，对回执未知立即暂停核对，不能把重复读取本地记录显示成重新提交三次。

程序调用 `executeCapability` 可在第五参数传入 `signal: AbortSignal`。停止后任务为 `stopped`，已完成批次复用，已提交而中断的批次为 `uncertain`，未提交批次为 `pending`。独立命令行退出后再次查看原记录，不把未确认批次当成可重提失败。
