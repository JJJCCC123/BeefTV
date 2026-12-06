package folderflow

import (
	"slices"
	"strings"

	"infinite-canvas/backend/internal/kernel"
)

// Report accepts evidence only from the credential for the item's own canvas.
// Chat completion is deliberately not used as production completion evidence.
func (s *Service) Report(owner, canvas string, report Report) (Item, error) {
	if err := s.authorize(owner); err != nil {
		return Item{}, err
	}
	if report.Stage == "" || len(report.Stage) > 160 || len(report.TaskIDs) > 1000 || len(report.Review) > 16<<10 || len(report.Error) > 16<<10 {
		return Item{}, kernel.BadAuthRequest("制作步骤或回执过大")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	flows, err := s.read()
	if err != nil {
		return Item{}, err
	}
	for _, flow := range flows {
		if flow.ID != report.FlowID {
			continue
		}
		if flow.Status == "unavailable" {
			return Item{}, kernel.BadAuthRequest("制作记录不可读，不能覆盖原记录")
		}
		for i := range flow.Items {
			item := &flow.Items[i]
			if item.ID != report.ItemID {
				continue
			}
			if canvas == "" || item.CanvasID != canvas {
				return Item{}, kernel.Forbidden("不能回写其他画布的制作任务")
			}
			if item.Status == "succeeded" {
				if report.Stage == "completed" && report.ResultResourceID == item.ResultResourceID && report.Review == item.Review {
					return *item, nil
				}
				return Item{}, kernel.NewAppError(409, "此素材已完成，不能覆盖原回执")
			}
			if !active(item.Status) {
				return Item{}, kernel.NewAppError(409, "此素材没有正在执行的回合")
			}
			tasks := append([]string{}, item.TaskIDs...)
			for _, id := range report.TaskIDs {
				if !slices.Contains(tasks, id) {
					tasks = append(tasks, id)
				}
			}
			if len(tasks) > 1000 {
				return Item{}, kernel.BadAuthRequest("一条素材关联的任务过多")
			}
			finalReady := false
			for _, id := range tasks {
				task, err := s.driver.Task(owner, id)
				if err != nil {
					return Item{}, err
				}
				if task == nil || task.UserID != owner || task.ProjectID != canvas {
					return Item{}, kernel.Forbidden("原任务不属于当前画布")
				}
				if item.StartedAt.IsZero() || task.CreatedAt.Before(item.StartedAt) {
					return Item{}, kernel.BadAuthRequest("不能把本次素材开始前的历史任务当成本次制作结果")
				}
				if task.Outcome != nil && task.Outcome.Phase == "ready" {
					for _, output := range task.Outputs {
						if output.ResourceID != "" && output.ResourceID == report.ResultResourceID && output.MediaType == "video" {
							finalReady = true
						}
					}
				}
			}
			if report.Stage == "completed" && (report.Error != "" || strings.TrimSpace(report.Review) == "" || !finalReady) {
				return Item{}, kernel.BadAuthRequest("完成需要本画布已取回的最终视频和具体复核结论；聊天结束或上游完成不等同于成片可用")
			}
			item.TaskIDs = tasks
			item.Stage = report.Stage
			item.Error = report.Error
			item.Review = report.Review
			if report.Error != "" {
				item.Status = "failed"
			} else if report.Stage == "completed" {
				item.Status = "succeeded"
				item.ResultResourceID = report.ResultResourceID
			}
			if err := s.save(&flow); err != nil {
				return Item{}, err
			}
			return *item, nil
		}
	}
	return Item{}, kernel.NotFound("制作素材不存在")
}
