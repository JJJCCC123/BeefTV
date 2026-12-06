package handler

import (
	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/codexchat"
	"infinite-canvas/backend/internal/kernel"
	"net/http"
	"strconv"
)

func registerLocalChatHistoryRoutes(group *gin.RouterGroup, svc CanvasAPIService, domain *codexchat.Service) {
	group.GET("/history", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		page, pageErr := strconv.Atoi(c.DefaultQuery("page", "1"))
		pageSize, sizeErr := strconv.Atoi(c.DefaultQuery("pageSize", "20"))
		if pageErr != nil || sizeErr != nil {
			failService(c, kernel.BadAuthRequest("历史对话分页无效"))
			return
		}
		data, err := domain.History(user.ID, c.Query("scope"), page, pageSize)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, data)
	})
	group.GET("/history/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		data, err := domain.HistorySession(user.ID, c.Query("scope"), c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, data)
	})
	group.POST("/history/:id/restore", func(c *gin.Context) {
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
		data, err := domain.RestoreHistory(user.ID, req.Scope, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, data)
	})
}
