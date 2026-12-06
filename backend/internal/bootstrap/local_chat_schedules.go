package bootstrap

import (
	"errors"
	"gorm.io/gorm"
	"infinite-canvas/backend/internal/codexchat"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/repository"
	"strings"
)

func configureLocalChatSchedules(repo *repository.Repository, owner string, codex, buddy *codexchat.Service) {
	validate := func(user, scope string) error {
		if user == "" || user != owner {
			return kernel.Forbidden("缺少当前工作区身份")
		}
		if scope == "workspace" {
			return nil
		}
		if strings.TrimSpace(scope) == "" || len(scope) > 256 {
			return kernel.BadAuthRequest("请选择目标画布或工作区")
		}
		if _, err := repo.CanvasProjectMetadata(user, scope); err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return kernel.Forbidden("目标画布不存在或不属于当前工作区")
			}
			return err
		}
		return nil
	}
	codex.ConfigureSchedules(repo, owner, "codex", validate)
	buddy.ConfigureSchedules(repo, owner, "workbuddy", validate)
	codex.ConfigureCanvasControl(repo, validate)
	buddy.ConfigureCanvasControl(repo, validate)
}
