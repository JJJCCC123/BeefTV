package handler

import (
	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/codexchat"
	"infinite-canvas/backend/internal/kernel"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

func localChatPagination(c *gin.Context) (int, int) {
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	size, _ := strconv.Atoi(c.DefaultQuery("pageSize", "20"))
	return page, size // The domain rejects zero, overflow and invalid values.
}

type chatControlRequest struct {
	codexchat.DispatchInput
	Action         string `json:"action"`
	ConversationID string `json:"conversationId"`
	Query          string `json:"q"`
	Page           int    `json:"page"`
	Offset         int    `json:"offset"`
	Limit          int    `json:"limit"`
}

// This static ops entry deliberately bypasses neither desktop trust nor normal
// external capabilities: only a credential minted for a global Codex turn is accepted.
func registerLocalChatControl(r *gin.RouterGroup, svc CanvasAPIService, domain *codexchat.Service, clients *agentops.ClientRegistry, prefix string) {
	if prefix != "/codex" {
		return
	}
	r.POST("/ops/codex-chat-control", func(c *gin.Context) {
		if !isLoopbackRequest(c.Request) {
			failService(c, kernel.Forbidden("画布对话控制仅供本机全局对话使用"))
			return
		}
		registration, valid := clients.Lookup(strings.TrimSpace(c.GetHeader("X-Beeftv-Client")), strings.TrimSpace(strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer ")))
		if !valid || registration.Origin != "local-chat-control:codex" {
			failService(c, kernel.Forbidden("此连接不能控制画布对话"))
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 300<<10)
		var req chatControlRequest
		if c.ShouldBindJSON(&req) != nil {
			failService(c, kernel.BadAuthRequest("画布对话控制参数无效"))
			return
		}
		switch req.Action {
		case "list":
			if req.Page == 0 {
				req.Page = 1
			}
			data, err := domain.CanvasConversations(user.ID, req.Query, "", req.Page, 20)
			if err != nil {
				failService(c, err)
				return
			}
			ok(c, data)
		case "read":
			if req.CanvasID == "workspace" || req.CanvasID == "" || req.Offset < 0 || req.Limit < 0 || req.Limit > 100 {
				failService(c, kernel.BadAuthRequest("请选择画布并提供有效的记录范围"))
				return
			}
			data, err := domain.ConversationSession(user.ID, req.CanvasID, req.ConversationID)
			if err != nil {
				failService(c, err)
				return
			}
			limit := req.Limit
			if limit == 0 {
				limit = 30
			}
			start := min(req.Offset, len(data.Messages))
			ok(c, gin.H{"conversationId": data.ConversationID, "messages": data.Messages[start:min(start+limit, len(data.Messages))],
				"total": len(data.Messages), "offset": start, "limit": limit, "busy": data.Busy, "error": data.Error, "canSteer": data.CanSteer})
		case "send", "stop":
			if registration.Mode != agentops.ClientReadWrite {
				failService(c, kernel.Forbidden("此连接仅能读取画布对话"))
				return
			}
			req.DispatchInput.Action = req.Action
			data, err := domain.Dispatch(c.Request.Context(), user.ID, req.DispatchInput)
			if err != nil {
				failService(c, err)
				return
			}
			ok(c, data)
		default:
			failService(c, kernel.BadAuthRequest("未知的画布对话操作"))
		}
	})
}
