package handler

import (
	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/agentconnect"
	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/codexchat"
	"infinite-canvas/backend/internal/kernel"
	"net/http"
)

func registerLocalChatRoutes(r *gin.RouterGroup, svc CanvasAPIService, domain *codexchat.Service, trust func(*http.Request) bool, prefix string) {
	clients := agentops.NewClientRegistry(svc.DataDir())
	domain.SetCanvasMCP(func(access, scope string) (agentconnect.LaunchSpec, func(), error) {
		cli, available := bundledCLIPath()
		if !available {
			return agentconnect.LaunchSpec{}, nil, kernel.BadAuthRequest("缺少随包画布工具，请使用完整桌面发行包")
		}
		return agentconnect.StartLocalChat(clients, svc.DataDir(), cli, prefix[1:], access, scope)
	})
	registerLocalChatControl(r, svc, domain, clients, prefix)
	registerFolderFlowControl(r, svc, domain, clients, prefix)
	group := r.Group(prefix)
	group.Use(func(c *gin.Context) {
		if !requireDesktopUITrust(c, svc, trust) {
			c.Abort()
			return
		}
		c.Next()
	})
	registerLocalChatTaskRoutes(group, svc, domain)
	registerLocalChatHistoryRoutes(group, svc, domain)
	registerLocalChatUserInputRoute(group, svc, domain)
	registerFolderFlowRoutes(group, svc, domain, prefix)
	group.GET("/canvases", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		page, size := localChatPagination(c)
		data, err := domain.CanvasConversations(user.ID, c.Query("q"), c.Query("folderId"), page, size)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, data)
	})
	group.GET("/status", func(c *gin.Context) {
		if _, err := currentUser(c, svc); err != nil {
			failService(c, err)
			return
		}
		data, err := domain.Status(c.Request.Context())
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, data)
	})
	group.GET("/session", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		data, err := domain.ConversationSession(user.ID, c.Query("scope"), c.Query("conversationId"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, data)
	})
	group.POST("/steer", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 300<<10)
		var req codexchat.Request
		if c.ShouldBindJSON(&req) != nil {
			failService(c, kernel.BadAuthRequest("补充消息格式无效"))
			return
		}
		data, err := domain.Steer(c.Request.Context(), user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, data)
	})
	group.POST("/image", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 21<<20)
		defer func() {
			if c.Request.MultipartForm != nil {
				_ = c.Request.MultipartForm.RemoveAll()
			}
		}()
		file, err := c.FormFile("file")
		if err != nil {
			failService(c, kernel.BadAuthRequest("请选择图片"))
			return
		}
		reader, err := file.Open()
		if err != nil {
			failService(c, err)
			return
		}
		defer reader.Close()
		data, err := domain.UploadImage(user.ID, c.PostForm("scope"), file.Filename, reader)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, data)
	})
	group.GET("/image", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		path, err := domain.ReadImage(user.ID, c.Query("scope"), c.Query("id"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		c.File(path)
	})
	group.POST("/message", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 300<<10)
		var req codexchat.Request
		if c.ShouldBindJSON(&req) != nil {
			failService(c, kernel.BadAuthRequest("对话内容格式无效"))
			return
		}
		data, err := domain.Send(user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, data)
	})
	group.POST("/stop", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req struct {
			Scope string `json:"scope"`
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8<<10)
		if c.ShouldBindJSON(&req) != nil {
			failService(c, kernel.BadAuthRequest("对话范围无效"))
			return
		}
		if err := domain.Stop(user.ID, req.Scope); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{})
	})
	group.POST("/new", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req struct {
			Scope string `json:"scope"`
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8<<10)
		if c.ShouldBindJSON(&req) != nil {
			failService(c, kernel.BadAuthRequest("对话范围无效"))
			return
		}
		data, err := domain.Reset(user.ID, req.Scope)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, data)
	})
	group.POST("/approval", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req struct {
			Scope  string `json:"scope"`
			ID     string `json:"id"`
			Accept bool   `json:"accept"`
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8<<10)
		if c.ShouldBindJSON(&req) != nil {
			failService(c, kernel.BadAuthRequest("确认内容无效"))
			return
		}
		if err := domain.Decide(user.ID, req.Scope, req.ID, req.Accept); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{})
	})
}
