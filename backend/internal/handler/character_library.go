package handler

import (
	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/characterlibrary"
	"infinite-canvas/backend/internal/kernel"
	"net/http"
	"strconv"
)

func registerCharacterLibraryRoutes(r *gin.RouterGroup, owners workspaceOwners, domain *characterlibrary.Service) {
	r.GET("/character-library/config", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		path, err := domain.Config(user.ID)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"catalogPath": path})
	})
	r.POST("/character-library/config", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8<<10)
		var req struct {
			CatalogPath string `json:"catalogPath"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			failService(c, kernel.BadAuthRequest("角色库路径格式无效"))
			return
		}
		if err := domain.Configure(user.ID, req.CatalogPath); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{})
	})
	r.GET("/character-library/items", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		page, _ := strconv.Atoi(c.Query("page"))
		size, _ := strconv.Atoi(c.Query("pageSize"))
		result, err := domain.List(user.ID, characterlibrary.Query{Section: c.Query("section"), Search: c.Query("q"), Topic: c.Query("topic"), Style: c.Query("style"), Group: c.Query("group"), Secondary: c.Query("secondary"), Theme: c.Query("theme"), Source: c.Query("source"), Page: page, PageSize: size})
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	r.GET("/character-library/items/:id", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := domain.Detail(user.ID, c.Query("section"), c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	r.GET("/character-library/media/:id", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		path, err := domain.Media(user.ID, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, max-age=86400")
		c.Header("X-Content-Type-Options", "nosniff")
		c.File(path)
	})
}
