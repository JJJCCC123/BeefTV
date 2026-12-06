package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func runMCP(c *client, args []string) error {
	if len(args) == 0 || args[0] != "serve" {
		return &cliError{code: exitUsage, reason: "missing_subcommand", msg: "mcp 需要 serve"}
	}
	fs := flag.NewFlagSet("mcp serve", flag.ContinueOnError)
	control := fs.String("chat-control", "", "仅供全局对话的专用控制工具")
	canvasScope := fs.String("canvas-scope", "", "画布对话的制作回执范围")
	readOnly := fs.Bool("read-only", false, "只暴露只读工具")
	allBusiness := fs.Bool("all-business-tools", os.Getenv("BEEFTV_MCP_ALL_BUSINESS_TOOLS") == "1", "把每个底层业务接口注册成单独的工具（默认只给 business.list / business.call 两个入口）")
	if err := fs.Parse(args[1:]); err != nil {
		return flagError(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	startupCtx, cancel := context.WithTimeout(ctx, mcpStartupTimeout)
	ops, err := c.listOpsCtx(startupCtx, *readOnly)
	timedOut := errors.Is(startupCtx.Err(), context.DeadlineExceeded)
	cancel()
	if timedOut {
		return &cliError{code: exitTransportFailure, reason: "mcp_startup_timeout", msg: "连接 BeefTV 工作区超过 5 秒，请确认 BeefTV 已启动且工作区可以访问"}
	}
	if err != nil {
		return err
	}
	server := mcp.NewServer(&mcp.Implementation{Name: "beeftv", Version: "1.0.0"}, nil)
	filteredOps := make([]opDescriptor, 0, len(ops))
	for _, op := range ops {
		if isDefaultMCPOperation(op.ID) {
			filteredOps = append(filteredOps, op)
		}
	}
	ops = filteredOps
	registeredTools := len(ops)
	business, businessErr := c.businessTools(ctx)
	if businessErr != nil {
		var unavailable *cliError
		if !errors.As(businessErr, &unavailable) || unavailable.code != exitNotFound {
			return businessErr
		}
	} else if *allBusiness {
		registerBusinessMCP(server, c, business, *readOnly)
		for _, tool := range business {
			if !*readOnly || tool.ReadOnly {
				registeredTools++
			}
		}
	} else {
		registeredTools += registerBusinessGateway(server, c, business, *readOnly)
	}
	if *control != "" {
		if *control != "codex" {
			return flagError(fmt.Errorf("不支持的全局对话提供方"))
		}
		registeredTools += registerChatControlMCP(server, c, *control, *readOnly)
		registeredTools += registerFolderFlowMCP(server, c, true, "", *readOnly)
	} else if *canvasScope != "" {
		registeredTools += registerFolderFlowMCP(server, c, false, *canvasScope, *readOnly)
	}
	for _, op := range ops {
		descriptor := op
		server.AddTool(&mcp.Tool{Name: descriptor.ID, Description: descriptor.Summary, InputSchema: descriptor.Params,
			Annotations: &mcp.ToolAnnotations{ReadOnlyHint: descriptor.ReadOnly}},
			func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
				args := map[string]any{}
				if req.Params != nil && req.Params.Arguments != nil {
					raw, err := json.Marshal(req.Params.Arguments)
					if err != nil {
						return toolError(&cliError{code: exitBadRequest, reason: "invalid_arguments", msg: err.Error()}), nil
					}
					if err := json.Unmarshal(raw, &args); err != nil {
						return toolError(&cliError{code: exitBadRequest, reason: "invalid_arguments", msg: err.Error()}), nil
					}
				}
				requestID := ""
				if !descriptor.ReadOnly {
					// 写操作必须由调用方给出稳定幂等键：模型重试同一操作要复用同一个值。
					value, _ := args["operationId"].(string)
					requestID = strings.TrimSpace(value)
					if requestID == "" {
						return toolError(&cliError{code: exitBadRequest, reason: "missing_operation_id",
							msg: "写操作必须在参数里提供 operationId，并在重试时复用同一个值"}), nil
					}
				}
				delete(args, "operationId")
				delete(args, "opId")
				params, err := json.Marshal(args)
				if err != nil {
					return toolError(&cliError{code: exitInternal, reason: "encode_failed", msg: err.Error()}), nil
				}
				result, err := c.callOpCtx(ctx, descriptor.ID, requestID, params)
				if err != nil {
					return toolError(err), nil
				}
				return &mcp.CallToolResult{Content: opToolContent(result)}, nil
			})
	}
	_, baseSource := resolveBaseURL()
	fmt.Fprintf(os.Stderr, "beeftv mcp serve: %d 个工具，base=%s（%s），client=%s\n", registeredTools, c.currentBaseURL(), baseSource, orNone(c.clientID))
	c.servingMCP = true
	return server.Run(ctx, &mcp.StdioTransport{})
}
