package handler

import (
	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/codexchat"
	"infinite-canvas/backend/internal/kernel"
	"net/http"
)

func registerLocalChatTaskRoutes(group *gin.RouterGroup, svc CanvasAPIService, domain *codexchat.Service) {
	group.POST("/goal", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 300<<10)
		var req codexchat.GoalMutation
		if c.ShouldBindJSON(&req) != nil {
			failService(c, kernel.BadAuthRequest("目标任务格式无效"))
			return
		}
		result, err := domain.ChangeGoal(c.Request.Context(), user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	group.GET("/schedules", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := domain.Schedules(user.ID, c.Query("scope"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	group.POST("/schedules", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 300<<10)
		var req codexchat.ScheduleInput
		if c.ShouldBindJSON(&req) != nil {
			failService(c, kernel.BadAuthRequest("定时任务格式无效"))
			return
		}
		result, err := domain.CreateSchedule(user.ID, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	group.PATCH("/schedules/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8<<10)
		var req struct {
			Enabled *bool `json:"enabled"`
		}
		if c.ShouldBindJSON(&req) != nil || req.Enabled == nil {
			failService(c, kernel.BadAuthRequest("请选择启用或暂停"))
			return
		}
		if err := domain.SetScheduleEnabled(user.ID, c.Param("id"), *req.Enabled); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{})
	})
	group.DELETE("/schedules/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := domain.DeleteSchedule(user.ID, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{})
	})
}
