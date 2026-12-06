package main

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func registerChatControlMCP(server *mcp.Server, c *client, provider string, readOnly bool) int {
	definitions := []struct {
		action, name, description, schema string
		write                             bool
	}{
		{"list", "canvas_chat_list", "查询本工作区画布及原对话状态，按名称筛选，按 total/page 分页；重名时请用户选择", `{"type":"object","properties":{"q":{"type":"string"},"page":{"type":"integer","minimum":1}},"additionalProperties":false}`, false},
		{"read", "canvas_chat_read", "分页读取指定画布原对话完整正文，不启动、不恢复会话；可用 conversationId 读取旧派发的原会话", `{"type":"object","properties":{"canvasId":{"type":"string"},"conversationId":{"type":"string"},"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":100}},"required":["canvasId"],"additionalProperties":false}`, false},
		{"send", "canvas_chat_send", "把用户明确要求的文字指令发入指定画布原对话，保留其上下文和配置。提供稳定 operationId；sent 仅表示已接收，failed/uncertain 不可自动换编号重发", `{"type":"object","properties":{"canvasId":{"type":"string"},"text":{"type":"string"},"operationId":{"type":"string"}},"required":["canvasId","text","operationId"],"additionalProperties":false}`, true},
		{"stop", "canvas_chat_stop", "按用户要求停止指定画布的助手回复，不等同于取消已提交的媒体生成；同一次操作复用 operationId", `{"type":"object","properties":{"canvasId":{"type":"string"},"operationId":{"type":"string"}},"required":["canvasId","operationId"],"additionalProperties":false}`, true},
	}
	count := 0
	for _, definition := range definitions {
		if definition.write && readOnly {
			continue
		}
		count++
		server.AddTool(&mcp.Tool{Name: definition.name, Description: definition.description, InputSchema: json.RawMessage(definition.schema), Annotations: &mcp.ToolAnnotations{ReadOnlyHint: !definition.write}},
			func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
				args := map[string]any{}
				if req.Params != nil && len(req.Params.Arguments) > 0 {
					if err := json.Unmarshal(req.Params.Arguments, &args); err != nil {
						return toolError(err), nil
					}
				}
				args["action"] = definition.action
				data, err := c.do(ctx, http.MethodPost, "/ops/"+provider+"-chat-control", args)
				if err != nil {
					return toolError(err), nil
				}
				return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(data)}}}, nil
			})
	}
	return count
}
