package handler

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/pluginruntime"
)

func registerRedrawFlowRoutes(r *gin.RouterGroup, svc CanvasAPIService, domain *pluginruntime.Host, trust func(*http.Request) bool) {
	group := r.Group("/plugins/redraw-flow")
	group.Use(func(c *gin.Context) {
		if !requireDesktopUITrust(c, svc, trust) {
			c.Abort()
			return
		}
		c.Next()
	})
	group.GET("", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"canvasIds": domain.Active(user.ID)})
	})
	group.GET("/:canvasId", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := domain.Status(user.ID, c.Param("canvasId"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	group.POST("/:canvasId/stop", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := domain.Stop(user.ID, c.Param("canvasId")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"stopping": true})
	})
	group.POST("/:canvasId", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10)
		var request pluginruntime.Request
		if c.ShouldBindJSON(&request) != nil {
			failService(c, kernel.BadAuthRequest("流程参数无效"))
			return
		}
		request.CanvasID = c.Param("canvasId")
		execution, err := domain.Start(user.ID, request)
		if err != nil {
			var appError *kernel.AppError
			if errors.As(err, &appError) {
				failService(c, err)
			} else {
				failService(c, kernel.BadAuthRequest(err.Error()))
			}
			return
		}
		if request.Action != "run" {
			ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
			defer cancel()
			select {
			case <-execution.Done():
			case <-ctx.Done():
				failService(c, kernel.BadAuthRequest("配置仍在处理中，请查看画布后重试"))
				return
			}
		}
		result := execution.Status()
		current, err := domain.Status(user.ID, request.CanvasID)
		if err != nil {
			failService(c, err)
			return
		}
		if result.Error != "" {
			failService(c, kernel.BadAuthRequest(result.Error))
			return
		}
		result.Running, result.Stopping = current.Running, current.Stopping
		ok(c, result)
	})
}
