package codexchat

import (
	"errors"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"time"
)

// StartSchedules starts only after canvas MCP wiring and the HTTP listener are ready.
func (s *Service) StartSchedules() {
	if s.folderFlows != nil {
		s.mu.Lock()
		if !s.closed {
			s.jobs.Add(1)
			go func() { defer s.jobs.Done(); s.folderFlows.Start(s.ctx) }()
		}
		s.mu.Unlock()
	}
	if s.schedules == nil {
		return
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.jobs.Add(1)
	s.mu.Unlock()
	go func() {
		defer s.jobs.Done()
		timer := time.NewTicker(time.Second)
		defer timer.Stop()
		for {
			select {
			case <-s.ctx.Done():
				return
			case now := <-timer.C:
				s.schedules.mu.Lock()
				s.schedules.err = s.schedules.tick(now.UTC())
				s.schedules.mu.Unlock()
			}
		}
	}()
}

func nextScheduleFields(row model.LocalChatSchedule, now time.Time) map[string]any {
	fields := map[string]any{"enabled": false, "next_run_at": nil}
	if row.IntervalMinutes > 0 && row.NextRunAt != nil {
		interval := time.Duration(row.IntervalMinutes) * time.Minute
		next := row.NextRunAt.Add((now.Sub(*row.NextRunAt)/interval + 1) * interval)
		fields["enabled"], fields["next_run_at"] = true, next
	}
	return fields
}

// Called under scheduler.mu; a due run is claimed durably before any model submission.
func (m *scheduler) tick(now time.Time) error {
	rows, err := m.store.LocalChatSchedules(m.owner, m.provider, "")
	if err != nil {
		return err
	}
	for _, row := range rows {
		if m.service.ctx.Err() != nil {
			return nil
		}
		if run := m.runs[row.ID]; run != nil {
			if run.dispatchFields != nil {
				if err := m.store.UpdateLocalChatSchedule(m.owner, m.provider, row.ID, run.dispatchFields); err != nil {
					return err
				}
				run.dispatchFields = nil
			}
			if run.result == nil {
				select {
				case result := <-run.done:
					run.result = &result
				default:
				}
			}
			fields := map[string]any{"last_status": "running"}
			if run.result != nil {
				fields["last_status"], fields["last_error"] = "succeeded", ""
				if run.result.Error != "" {
					fields["last_status"], fields["last_error"] = "failed", run.result.Error
				}
				if run.result.Error == "" && row.Mode == "goal" {
					if run.result.Goal == nil {
						fields["last_status"] = "stopped"
					} else if run.result.Goal.Status != "complete" {
						fields["last_status"] = run.result.Goal.Status
					}
				}
			}
			if row.LastStatus != "running" || run.result != nil {
				if err := m.store.UpdateLocalChatSchedule(m.owner, m.provider, row.ID, fields); err != nil {
					return err
				}
			}
			if run.result != nil {
				delete(m.runs, row.ID)
			}
			continue
		}
		if row.LastStatus == "running" || row.LastStatus == "dispatching" {
			// A crash leaves an uncertain execution. Never replay it automatically.
			if err := m.store.UpdateLocalChatSchedule(m.owner, m.provider, row.ID, map[string]any{"enabled": false, "last_status": "interrupted", "last_error": "软件上次关闭时任务尚未确认完成，请查看对话后再启用"}); err != nil {
				return err
			}
			continue
		}
		if !row.Enabled || row.NextRunAt == nil || row.NextRunAt.After(now) {
			continue
		}
		if err := m.validateScope(m.owner, row.Scope); err != nil {
			var invalid *kernel.AppError
			if !errors.As(err, &invalid) || invalid.Status >= 500 {
				return err
			}
			if err := m.store.UpdateLocalChatSchedule(m.owner, m.provider, row.ID, map[string]any{"enabled": false, "last_status": "failed", "last_error": "目标项目已不存在或不属于当前工作区"}); err != nil {
				return err
			}
			continue
		}
		state, err := m.service.Session(m.owner, row.Scope)
		if err != nil {
			return err
		}
		if state.Busy {
			if row.LastStatus != "waiting" {
				if err := m.store.UpdateLocalChatSchedule(m.owner, m.provider, row.ID, map[string]any{"last_status": "waiting"}); err != nil {
					return err
				}
			}
			continue
		}
		claimed, err := m.store.ClaimLocalChatSchedule(m.owner, m.provider, row.ID, now)
		if err != nil {
			return err
		}
		if !claimed {
			continue
		}
		view, err := scheduleView(row)
		if err != nil {
			return err
		}
		done := make(chan Session, 1)
		req := Request{Scope: row.Scope, Text: row.Prompt, Model: row.Model, ReasoningEffort: row.ReasoningEffort, Access: row.Access, Skills: view.Skills, completion: done}
		if row.Mode == "goal" {
			req.Goal = &GoalMutation{Action: "set", Objective: row.Prompt, TokenBudget: row.TokenBudget}
		}
		_, sendErr := m.service.Send(m.owner, req)
		if errors.Is(sendErr, ErrBusy) {
			if err := m.store.UpdateLocalChatSchedule(m.owner, m.provider, row.ID, map[string]any{"last_status": "waiting"}); err != nil {
				return err
			}
			continue
		}
		fields := nextScheduleFields(row, now)
		fields["last_status"] = "running"
		if sendErr != nil {
			fields["last_status"], fields["last_error"] = "failed", "任务未提交，请检查技能、模型和目标项目"
		} else {
			m.runs[row.ID] = &scheduledRun{done: done, dispatchFields: fields}
		}
		if err := m.store.UpdateLocalChatSchedule(m.owner, m.provider, row.ID, fields); err != nil {
			return err
		}
		if run := m.runs[row.ID]; run != nil {
			run.dispatchFields = nil
		}
	}
	return nil
}
