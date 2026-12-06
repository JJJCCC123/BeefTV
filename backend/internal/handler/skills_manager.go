package handler

import (
	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/skills"
	"net/http"
)

func registerSkillsManagerRoutes(r *gin.RouterGroup, owners workspaceOwners, domain *skills.Service) {
	r.POST("/skills/manager/sync", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		status, err := domain.SyncManager(c.Request.Context(), user.ID)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, status)
	})
	r.GET("/skills/manager", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		catalog, err := domain.ManagerCatalog(user.ID)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, catalog)
	})
	r.POST("/skills/manager", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8<<10)
		var req struct {
			Root string `json:"root"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, kernel.BadAuthRequest("中央库路径格式无效"))
			return
		}
		catalog, err := domain.ConnectManager(user.ID, req.Root)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, catalog)
	})
	r.POST("/skills/manager/import", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8<<10)
		var req struct {
			Slug string `json:"slug"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, kernel.BadAuthRequest("技能目录名格式无效"))
			return
		}
		item, err := domain.ImportManagerSkill(user.ID, req.Slug)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"skill": item})
	})
}
