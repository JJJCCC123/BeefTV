package main

import (
	"context"
	"encoding/json"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"net/http"
)

const folderConfigSchema = `{"type":"object","properties":{"id":{"type":"string","description":"稳定 UUID，同一计划重试复用"},"name":{"type":"string"},"concurrency":{"type":"integer","minimum":1,"maximum":100},"folders":{"type":"array","minItems":1,"maxItems":100,"items":{"type":"object","properties":{"canvasId":{"type":"string"},"name":{"type":"string"},"directory":{"type":"string"},"perRound":{"type":"integer","minimum":1},"rounds":{"type":"integer","minimum":1},"repeatSources":{"type":"boolean"},"actors":{"type":"array","items":{"type":"object","properties":{"role":{"type":"string"},"reference":{"type":"string"}},"required":["role","reference"],"additionalProperties":false}},"referenceAudio":{"type":"string"},"instructions":{"type":"string","description":"用户已跑通的制作步骤及音频用途；缺失时先询问，不自行替换流程"},"skills":{"type":"array","items":{"type":"string"}}},"required":["canvasId","name","directory","perRound","rounds","actors","instructions","skills"],"additionalProperties":false}}},"required":["id","name","concurrency","folders"],"additionalProperties":false}`

type folderTool struct {
	name, description, action, schema string
	write                             bool
}

func registerFolderFlowMCP(server *mcp.Server, c *client, global bool, scope string, readOnly bool) int {
	definitions := []folderTool{}
	if global {
		definitions = append(definitions,
			folderTool{"folder_workflow_list", "读取全部文件夹制作计划的实际进度、失败位置及任务编号", "list", `{"type":"object","properties":{},"additionalProperties":false}`, false},
			folderTool{"folder_workflow_read", "分页读取计划配置和每条素材步骤、原任务号及结果", "read", `{"type":"object","properties":{"id":{"type":"string"},"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":100}},"required":["id"],"additionalProperties":false}`, false},
			folderTool{"folder_workflow_plan", "按用户指定顺序及数量生成未启动计划。先核对真实画布、技能、演员映射、音频用途和已跑通的流程，缺失就询问。一次最多10000项。不触发生成", "plan", `{"type":"object","properties":{"config":` + folderConfigSchema + `},"required":["config"],"additionalProperties":false}`, true},
			folderTool{"folder_workflow_control", "按用户要求开始或暂停队列，或继续指定失败项。start实际运行创作技能；pause仅停后续派发；continue-item保留原任务号，不授权盲目重新生成", "", `{"type":"object","properties":{"id":{"type":"string"},"action":{"type":"string","enum":["start","pause","resume","continue-item"]},"itemId":{"type":"string"}},"required":["id","action"],"additionalProperties":false}`, true})
	} else if scope != "" {
		definitions = append(definitions, folderTool{"folder_workflow_checkpoint", "记录当前画布素材步骤及原taskIds；提交后立即保存编号。completed需要本画布已返回的视频资源及具体复核结论；失败填写error", "checkpoint", `{"type":"object","properties":{"flowId":{"type":"string"},"itemId":{"type":"string"},"stage":{"type":"string"},"taskIds":{"type":"array","items":{"type":"string"}},"resultResourceId":{"type":"string"},"review":{"type":"string"},"error":{"type":"string"}},"required":["flowId","itemId","stage"],"additionalProperties":false}`, true})
	}
	count := 0
	for _, definition := range definitions {
		if readOnly && definition.write {
			continue
		}
		count++
		server.AddTool(&mcp.Tool{Name: definition.name, Description: definition.description, InputSchema: json.RawMessage(definition.schema), Annotations: &mcp.ToolAnnotations{ReadOnlyHint: !definition.write}}, func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			args := map[string]any{}
			if req.Params != nil && len(req.Params.Arguments) > 0 {
				if err := json.Unmarshal(req.Params.Arguments, &args); err != nil {
					return toolError(err), nil
				}
			}
			if definition.action == "checkpoint" {
				args = map[string]any{"report": args, "canvasId": scope}
			}
			if definition.action != "" {
				args["action"] = definition.action
			}
			data, err := c.do(ctx, http.MethodPost, "/ops/codex-folder-flow", args)
			if err != nil {
				return toolError(err), nil
			}
			return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(data)}}}, nil
		})
	}
	return count
}
