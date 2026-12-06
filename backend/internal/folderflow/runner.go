package folderflow

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"time"

	"infinite-canvas/backend/internal/kernel"
)

func active(status string) bool { return status == "dispatching" || status == "running" }

// Pause only prevents new work. Existing chat and media tasks retain their IDs.
func (s *Service) Action(owner, id, action, itemID string) (Flow, error) {
	if err := s.authorize(owner); err != nil {
		return Flow{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	flows, err := s.read()
	if err != nil {
		return Flow{}, err
	}
	for _, flow := range flows {
		if flow.ID != id {
			continue
		}
		if flow.Status == "unavailable" {
			return Flow{}, kernel.BadAuthRequest("制作记录不可读，已保留原数据，请检查备份")
		}
		switch action {
		case "start", "resume":
			if flow.Status == "completed" || flow.Status == "completed_with_errors" {
				return Flow{}, kernel.BadAuthRequest("计划已结束；继续失败项请指定素材编号")
			}
			flow.Status = "running"
		case "pause":
			flow.Status = "paused"
		case "continue-item":
			found := false
			for i := range flow.Items {
				item := &flow.Items[i]
				if item.ID != itemID {
					continue
				}
				found = true
				if item.Status != "needs_review" && item.Status != "failed" {
					return Flow{}, kernel.BadAuthRequest("只能继续失败或待复核的素材")
				}
				item.Status = "pending"
				item.Error = ""
			}
			if !found {
				return Flow{}, kernel.NotFound("素材不属于此制作计划")
			}
			flow.Status = "running"
		default:
			return Flow{}, kernel.BadAuthRequest("请选择开始、暂停或继续指定素材")
		}
		flow.Error = ""
		if err := s.save(&flow); err != nil {
			return Flow{}, err
		}
		return flow, nil
	}
	return Flow{}, kernel.NotFound("制作计划不存在")
}

func (s *Service) Start(ctx context.Context) {
	timer := time.NewTicker(time.Second)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			_ = s.Tick()
		}
	}
}

// Tick never replays a saved dispatch intent. Recovery reconciles the original
// chat's message identity, even when the process stopped before saving its ack.
func (s *Service) Tick() (err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	defer func() { s.lastErr = err }()
	flows, err := s.read()
	if err != nil {
		return err
	}
	reserved := map[string]bool{}
	running := 0
	for f := range flows {
		flow := &flows[f]
		changed := false
		for i := range flow.Items {
			item := &flow.Items[i]
			if !active(item.Status) {
				continue
			}
			state, err := s.driver.State(s.owner, item.CanvasID, item.ConversationID, item.DispatchID)
			if err != nil {
				item.Status = "needs_review"
				item.Error = "原对话暂不可核对，请进入画布检查后继续"
				changed = true
				continue
			}
			if state.Busy {
				reserved[item.CanvasID] = true
				running++
			}
			if !state.HasDispatch {
				item.Status = "needs_review"
				item.Error = "上次提交结果未确认，不会自动重发，请核对原对话"
				changed = true
				continue
			}
			if !state.Busy {
				item.Status = "needs_review"
				item.Error = state.ReplyError
				if item.Error == "" {
					item.Error = "回复已结束，但尚未收到成片及复核回执"
				}
				changed = true
			} else if item.Status != "running" {
				item.Status = "running"
				changed = true
			}
		}
		if changed {
			if err := s.save(flow); err != nil {
				return err
			}
		}
	}
	for f := range flows {
		flow := &flows[f]
		if flow.Status != "running" {
			continue
		}
		round := 0
		for _, item := range flow.Items {
			if item.Status == "pending" || active(item.Status) {
				if round == 0 || item.Round < round {
					round = item.Round
				}
			}
		}
		if round == 0 {
			flow.Status = "completed"
			for _, item := range flow.Items {
				if item.Status != "succeeded" {
					flow.Status = "completed_with_errors"
					break
				}
			}
			if err := s.save(flow); err != nil {
				return err
			}
			continue
		}
		if running >= flow.Concurrency {
			continue
		}
		// Iterate in the saved round > folder > source order. At most one item
		// per canvas runs at a time; busy folders do not hold up other folders.
		for i := range flow.Items {
			item := &flow.Items[i]
			if item.Status != "pending" || item.Round != round || reserved[item.CanvasID] {
				continue
			}
			folder := flow.Folders[item.FolderIndex]
			state, err := s.driver.State(s.owner, item.CanvasID, "", "")
			if err != nil {
				item.Status = "needs_review"
				item.Error = "目标画布对话暂不可读取，请检查原对话后继续此条"
				if err := s.save(flow); err != nil {
					return err
				}
				continue
			}
			if state.Busy || state.GoalActive {
				reserved[item.CanvasID] = true
				continue
			}
			if item.ConversationID != "" && state.ConversationID != item.ConversationID {
				item.Status = "needs_review"
				item.Error = "画布已切换到新对话，请在历史中恢复原对话后继续此条"
				if err := s.save(flow); err != nil {
					return err
				}
				continue
			}
			if err := s.driver.Validate(s.owner, folder); err != nil {
				item.Status = "failed"
				item.Error = "画布、技能或引用配置不可用，请检查后继续"
				if err := s.save(flow); err != nil {
					return err
				}
				continue
			}
			if err := validateReferences(folder); err != nil {
				item.Status = "failed"
				item.Error = err.Error()
				if err := s.save(flow); err != nil {
					return err
				}
				continue
			}
			info, err := os.Stat(item.Source)
			if err != nil || info.Size() != item.Size || info.ModTime().UnixNano() != item.Modified {
				item.Status = "failed"
				item.Error = "源视频在计划创建后发生变化，请重新创建计划"
				if err := s.save(flow); err != nil {
					return err
				}
				continue
			}
			if state.Access != "full" {
				item.Status = "failed"
				item.Error = "目标画布当前为只读，请切换完全访问后继续"
				if err := s.save(flow); err != nil {
					return err
				}
				continue
			}
			item.Attempt++
			item.DispatchID = fmt.Sprintf("folder-flow/%s/%s/%d", flow.ID, item.ID, item.Attempt)
			if item.StartedAt.IsZero() {
				item.StartedAt = time.Now().UTC()
			}
			item.ConversationID = state.ConversationID
			item.Status = "dispatching"
			item.Error = ""
			if err := s.save(flow); err != nil {
				return err
			}
			// Only one new chat is launched per tick, so a large plan cannot
			// flood the host. Upstream media pacing remains owned by tasks.
			if err := s.driver.Send(s.owner, folder, *item, itemPrompt(*flow, *item)); err != nil {
				item.Status = "needs_review"
				item.Error = "未确认助手接收，请核对原对话；不会自动重复提交"
				if saveErr := s.save(flow); saveErr != nil {
					return saveErr
				}
				return err
			}
			item.Status = "running"
			return s.save(flow)
		}
	}
	return nil
}

func itemPrompt(flow Flow, item Item) string {
	folder := flow.Folders[item.FolderIndex]
	data, _ := json.Marshal(struct {
		FlowID string `json:"flowId"`
		Item   Item   `json:"item"`
		Folder Folder `json:"folder"`
	}{flow.ID, item, folder})
	return productionRules + "\n\n执行这一条已授权的文件夹制作任务，当前配置：\n" + string(data)
}
