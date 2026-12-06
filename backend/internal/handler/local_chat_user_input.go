package handler

import (
	"infinite-canvas/backend/internal/codexchat"
	"infinite-canvas/backend/internal/kernel"
	"net/http"

	"github.com/gin-gonic/gin"
)

func registerLocalChatUserInputRoute(group *gin.RouterGroup, svc CanvasAPIService, domain *codexchat.Service) {
	group.POST("/user-input", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10)
		var reply codexchat.UserInputReply
		if c.ShouldBindJSON(&reply) != nil {
			failService(c, kernel.BadAuthRequest("选择答复格式无效"))
			return
		}
		data, err := domain.AnswerUserInput(user.ID, reply)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, data)
	})
}
