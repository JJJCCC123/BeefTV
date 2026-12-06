package codexchat

import (
	"encoding/json"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

type ScheduleStore interface {
	LocalChatSchedules(string, string, string) ([]model.LocalChatSchedule, error)
	LocalChatSchedule(string, string, string) (model.LocalChatSchedule, error)
	CreateLocalChatSchedule(*model.LocalChatSchedule) error
	UpdateLocalChatSchedule(string, string, string, map[string]any) error
	DeleteLocalChatSchedule(string, string, string) error
	ClaimLocalChatSchedule(string, string, string, time.Time) (bool, error)
}

type ScheduleInput struct {
	Scope           string    `json:"scope"`
	Name            string    `json:"name"`
	Prompt          string    `json:"prompt"`
	Mode            string    `json:"mode"`
	Model           string    `json:"model"`
	ReasoningEffort string    `json:"reasoningEffort"`
	Access          string    `json:"access"`
	Skills          []string  `json:"skills"`
	TokenBudget     *int64    `json:"tokenBudget"`
	RunAt           time.Time `json:"runAt"`
	IntervalMinutes int64     `json:"intervalMinutes"`
}

type Schedule struct {
	model.LocalChatSchedule
	Skills []string `json:"skills"`
}

type scheduledRun struct {
	done           <-chan Session
	result         *Session
	dispatchFields map[string]any
}
type scheduler struct {
	mu              sync.Mutex
	store           ScheduleStore
	service         *Service
	owner, provider string
	validateScope   func(string, string) error
	runs            map[string]*scheduledRun
	err             error
}

// ConfigureSchedules is called by the composition root, before serving requests.
func (s *Service) ConfigureSchedules(store ScheduleStore, owner, provider string, validate func(string, string) error) {
	s.schedules = &scheduler{store: store, service: s, owner: owner, provider: provider, validateScope: validate, runs: map[string]*scheduledRun{}}
}

func (s *Service) scheduleManager(owner string) (*scheduler, error) {
	if s.schedules == nil {
		return nil, kernel.BadAuthRequest("当前运行环境未启用定时任务")
	}
	if owner == "" || owner != s.schedules.owner {
		return nil, kernel.Forbidden("定时任务不属于当前工作区")
	}
	return s.schedules, nil
}

func scheduleView(row model.LocalChatSchedule) (Schedule, error) {
	view := Schedule{LocalChatSchedule: row, Skills: []string{}}
	if row.SkillsJSON != "" {
		if err := json.Unmarshal([]byte(row.SkillsJSON), &view.Skills); err != nil {
			return Schedule{}, err
		}
	}
	return view, nil
}

func (s *Service) Schedules(owner, scope string) ([]Schedule, error) {
	m, err := s.scheduleManager(owner)
	if err != nil {
		return nil, err
	}
	if _, err := sessionKey(owner, scope); err != nil {
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.err != nil {
		return nil, kernel.BadAuthRequest("定时调度状态保存失败，正在重试，请稍后刷新")
	}
	rows, err := m.store.LocalChatSchedules(owner, m.provider, scope)
	if err != nil {
		return nil, err
	}
	views := make([]Schedule, 0, len(rows))
	for _, row := range rows {
		v, err := scheduleView(row)
		if err != nil {
			return nil, err
		}
		views = append(views, v)
	}
	return views, nil
}

func (s *Service) CreateSchedule(owner string, input ScheduleInput) (Schedule, error) {
	m, err := s.scheduleManager(owner)
	if err != nil {
		return Schedule{}, err
	}
	if err := m.validateScope(owner, input.Scope); err != nil {
		return Schedule{}, err
	}
	input.Name, input.Prompt = strings.TrimSpace(input.Name), strings.TrimSpace(input.Prompt)
	if input.Name == "" || len([]rune(input.Name)) > 160 || input.Prompt == "" || len(input.Prompt) > 256<<10 {
		return Schedule{}, kernel.BadAuthRequest("请填写任务名称（最多 160 字）和指令（最多 256 KB）")
	}
	if input.Mode != "message" && input.Mode != "goal" {
		return Schedule{}, kernel.BadAuthRequest("请选择对话或目标任务")
	}
	if input.Mode == "goal" && s.workbuddy != nil {
		return Schedule{}, kernel.BadAuthRequest("原生目标任务仅支持 Codex")
	}
	if input.Access != "full" && input.Access != "read-only" {
		return Schedule{}, kernel.BadAuthRequest("请选择访问权限")
	}
	if strings.TrimSpace(input.Model) == "" || len(input.Model) > 160 || len(input.Skills) > 20 {
		return Schedule{}, kernel.BadAuthRequest("请选择模型，最多选择 20 个技能")
	}
	if input.TokenBudget != nil && *input.TokenBudget <= 0 {
		return Schedule{}, kernel.BadAuthRequest("目标额度必须大于零")
	}
	if input.RunAt.IsZero() || !input.RunAt.After(time.Now()) {
		return Schedule{}, kernel.BadAuthRequest("首次运行时间必须晚于当前时间")
	}
	if input.IntervalMinutes < 0 || input.IntervalMinutes > 525600 {
		return Schedule{}, kernel.BadAuthRequest("重复间隔为 1 至 525600 分钟，单次任务填 0")
	}
	for _, skill := range input.Skills {
		if _, err := s.resolveSkill(owner, skill); err != nil {
			return Schedule{}, err
		}
	}
	skills, err := json.Marshal(input.Skills)
	if err != nil {
		return Schedule{}, err
	}
	runAt := input.RunAt.UTC()
	row := model.LocalChatSchedule{ID: uuid.NewString(), UserID: owner, Provider: m.provider, Scope: input.Scope, Name: input.Name, Prompt: input.Prompt, Mode: input.Mode, Model: input.Model, ReasoningEffort: input.ReasoningEffort, Access: input.Access, SkillsJSON: string(skills), TokenBudget: input.TokenBudget, IntervalMinutes: input.IntervalMinutes, Enabled: true, NextRunAt: &runAt}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.store.CreateLocalChatSchedule(&row); err != nil {
		return Schedule{}, err
	}
	return scheduleView(row)
}

func (s *Service) SetScheduleEnabled(owner, id string, enabled bool) error {
	m, err := s.scheduleManager(owner)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	row, err := m.store.LocalChatSchedule(owner, m.provider, id)
	if err != nil {
		return kernel.BadAuthRequest("定时任务不存在")
	}
	fields := map[string]any{"enabled": enabled}
	if enabled {
		if err := m.validateScope(owner, row.Scope); err != nil {
			return err
		}
		if row.NextRunAt == nil || row.NextRunAt.Before(time.Now()) {
			now := time.Now().UTC()
			fields["next_run_at"] = now
		}
	}
	if err := m.store.UpdateLocalChatSchedule(owner, m.provider, id, fields); err != nil {
		return err
	}
	if run := m.runs[id]; run != nil && run.dispatchFields != nil {
		for key, value := range fields {
			run.dispatchFields[key] = value
		}
	}
	return nil
}

func (s *Service) DeleteSchedule(owner, id string) error {
	m, err := s.scheduleManager(owner)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, err := m.store.LocalChatSchedule(owner, m.provider, id); err != nil {
		return kernel.BadAuthRequest("定时任务不存在")
	}
	if err := m.store.DeleteLocalChatSchedule(owner, m.provider, id); err != nil {
		return err
	}
	delete(m.runs, id)
	return nil
}
