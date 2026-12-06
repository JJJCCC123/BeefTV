package handler

import (
	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/agentconnect"
	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/codexchat"
	"infinite-canvas/backend/internal/folderflow"
	"infinite-canvas/backend/internal/kernel"
	"net/http"
	"strconv"
	"strings"
)

type folderFlowRequest struct {
	Action   string            `json:"action"`
	ID       string            `json:"id"`
	ItemID   string            `json:"itemId"`
	CanvasID string            `json:"canvasId"`
	Offset   int               `json:"offset"`
	Limit    int               `json:"limit"`
	Config   folderflow.Config `json:"config"`
	Report   folderflow.Report `json:"report"`
}

func folderFlowRead(c *gin.Context, domain *codexchat.Service, owner, id string, offset, limit int) {
	service, err := domain.FolderFlows()
	if err != nil {
		failService(c, err)
		return
	}
	if id != "" {
		data, err := service.Page(owner, id, offset, limit)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, data)
		return
	}
	data, err := service.Summaries(owner)
	if err != nil {
		failService(c, err)
		return
	}
	ok(c, data)
}

func folderFlowMutation(c *gin.Context, domain *codexchat.Service, owner string, req folderFlowRequest) {
	parent, err := domain.Session(owner, "workspace")
	if err != nil {
		failService(c, err)
		return
	}
	if parent.Access != "full" {
		failService(c, kernel.Forbidden("全局对话当前为只读，请选择完全访问"))
		return
	}
	service, err := domain.FolderFlows()
	if err != nil {
		failService(c, err)
		return
	}
	if req.Action == "plan" {
		flow, err := service.Plan(owner, req.Config)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"id": flow.ID, "status": flow.Status, "total": len(flow.Items), "config": flow.Config})
		return
	}
	flow, err := service.Action(owner, req.ID, req.Action, req.ItemID)
	if err != nil {
		failService(c, err)
		return
	}
	ok(c, gin.H{"id": flow.ID, "status": flow.Status})
}

func registerFolderFlowControl(r *gin.RouterGroup, svc CanvasAPIService, domain *codexchat.Service, clients *agentops.ClientRegistry, prefix string) {
	if prefix != "/codex" {
		return
	}
	r.POST("/ops/codex-folder-flow", func(c *gin.Context) {
		if !isLoopbackRequest(c.Request) {
			failService(c, kernel.Forbidden("文件夹制作仅供本机对话使用"))
			return
		}
		registration, valid := clients.Lookup(strings.TrimSpace(c.GetHeader("X-Beeftv-Client")), strings.TrimSpace(strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer ")))
		if !valid {
			failService(c, kernel.Forbidden("文件夹制作连接无效"))
			return
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 300<<10)
		var req folderFlowRequest
		if c.ShouldBindJSON(&req) != nil {
			failService(c, kernel.BadAuthRequest("文件夹制作参数无效"))
			return
		}
		if req.Action == "checkpoint" {
			if req.CanvasID == "" || registration.Mode != agentops.ClientReadWrite || registration.Origin != agentconnect.CanvasChatOrigin("codex", req.CanvasID) {
				failService(c, kernel.Forbidden("只能回写当前画布的制作任务"))
				return
			}
			service, err := domain.FolderFlows()
			if err != nil {
				failService(c, err)
				return
			}
			item, err := service.Report(user.ID, req.CanvasID, req.Report)
			if err != nil {
				failService(c, err)
				return
			}
			ok(c, item)
			return
		}
		if registration.Origin != "local-chat-control:codex" {
			failService(c, kernel.Forbidden("只有全局对话可以管理制作计划"))
			return
		}
		if req.Action == "list" || req.Action == "read" {
			folderFlowRead(c, domain, user.ID, req.ID, req.Offset, req.Limit)
			return
		}
		if registration.Mode != agentops.ClientReadWrite {
			failService(c, kernel.Forbidden("此连接仅能读取制作计划"))
			return
		}
		folderFlowMutation(c, domain, user.ID, req)
	})
}

func registerFolderFlowRoutes(group *gin.RouterGroup, svc CanvasAPIService, domain *codexchat.Service, prefix string) {
	if prefix != "/codex" {
		return
	}
	group.GET("/folder-flows/dashboard", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		query := folderflow.DashboardQuery{ID: c.Query("id"), Query: c.Query("q"), Kind: c.DefaultQuery("kind", "results")}
		query.Offset, err = strconv.Atoi(c.DefaultQuery("offset", "0"))
		if err == nil {
			query.Limit, err = strconv.Atoi(c.DefaultQuery("limit", "10"))
		}
		if err == nil {
			query.EntryOffset, err = strconv.Atoi(c.DefaultQuery("entryOffset", "0"))
		}
		if err == nil {
			query.OnlyErrors, err = strconv.ParseBool(c.DefaultQuery("onlyErrors", "false"))
		}
		if err != nil {
			failService(c, kernel.BadAuthRequest("总览查询范围无效"))
			return
		}
		service, err := domain.FolderFlows()
		if err != nil {
			failService(c, err)
			return
		}
		data, err := service.Dashboard(user.ID, query)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, data)
	})
	group.GET("/folder-flows", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		offset, offsetErr := strconv.Atoi(c.DefaultQuery("offset", "0"))
		limit, limitErr := strconv.Atoi(c.DefaultQuery("limit", "30"))
		if offsetErr != nil || limitErr != nil {
			failService(c, kernel.BadAuthRequest("素材记录范围无效"))
			return
		}
		folderFlowRead(c, domain, user.ID, c.Query("id"), offset, limit)
	})
	group.POST("/folder-flows/action", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8<<10)
		var req folderFlowRequest
		if c.ShouldBindJSON(&req) != nil {
			failService(c, kernel.BadAuthRequest("制作操作无效"))
			return
		}
		if req.Action != "pause" && req.Action != "resume" && req.Action != "continue-item" {
			failService(c, kernel.BadAuthRequest("请选择暂停或继续"))
			return
		}
		folderFlowMutation(c, domain, user.ID, req)
	})
}
