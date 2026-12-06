package codexchat

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"infinite-canvas/backend/internal/kernel"
)

// Goal is a snapshot of Codex's native goal; the CLI owns its lifecycle and usage.
type Goal struct {
	ThreadID        string `json:"threadId"`
	Objective       string `json:"objective"`
	Status          string `json:"status"`
	TokenBudget     *int64 `json:"tokenBudget"`
	TokensUsed      int64  `json:"tokensUsed"`
	TimeUsedSeconds int64  `json:"timeUsedSeconds"`
	CreatedAt       int64  `json:"createdAt"`
	UpdatedAt       int64  `json:"updatedAt"`
}

type GoalMutation struct {
	Scope           string   `json:"scope"`
	Action          string   `json:"action"`
	Objective       string   `json:"objective"`
	TokenBudget     *int64   `json:"tokenBudget,omitempty"`
	Model           string   `json:"model"`
	ReasoningEffort string   `json:"reasoningEffort"`
	Access          string   `json:"access"`
	Skills          []string `json:"skills"`
}

func (g GoalMutation) validate() error {
	if g.TokenBudget != nil && *g.TokenBudget <= 0 {
		return kernel.BadAuthRequest("目标额度必须大于零，留空表示不设置额度")
	}
	switch g.Action {
	case "set":
		if strings.TrimSpace(g.Objective) == "" || len(g.Objective) > 256<<10 {
			return kernel.BadAuthRequest("请填写目标，最多 256 KB")
		}
	case "pause", "resume", "clear":
	default:
		return kernel.BadAuthRequest("目标操作无效")
	}
	return nil
}

func nativeGoalMutation(ctx context.Context, c *rpcClient, threadID string, change GoalMutation, origin string) (*Goal, error) {
	params := map[string]any{"threadId": threadID}
	if change.Action == "clear" {
		return nil, c.call(ctx, "thread/goal/clear", params, nil)
	}
	params["origin"] = origin
	if change.Action == "set" {
		params["objective"] = strings.TrimSpace(change.Objective)
		params["tokenBudget"] = change.TokenBudget
	}
	params["status"] = "active"
	if change.Action == "pause" {
		params["status"] = "paused"
	}
	var result struct {
		Goal *Goal `json:"goal"`
	}
	err := c.call(ctx, "thread/goal/set", params, &result)
	return result.Goal, err
}

func (s *Service) ChangeGoal(ctx context.Context, owner string, change GoalMutation) (Session, error) {
	if s.workbuddy != nil {
		return Session{}, kernel.BadAuthRequest("原生目标任务仅支持 Codex，WorkBuddy 可使用定时对话")
	}
	if err := change.validate(); err != nil {
		return Session{}, err
	}
	key, err := s.scopeKey(owner, change.Scope)
	if err != nil {
		return Session{}, err
	}
	s.mu.Lock()
	st, err := s.load(key)
	if err != nil {
		s.mu.Unlock()
		return Session{}, err
	}
	if s.closed {
		s.mu.Unlock()
		return Session{}, kernel.BadAuthRequest("工作区正在关闭")
	}
	if change.Action != "set" && st.session.Goal == nil {
		s.mu.Unlock()
		return Session{}, kernel.BadAuthRequest("当前对话没有目标任务")
	}
	if !st.session.Busy {
		if change.Model == "" {
			change.Model = st.session.Model
		}
		if change.Access == "" {
			change.Access = st.session.Access
		}
		if change.ReasoningEffort == "" {
			change.ReasoningEffort = st.session.ReasoningEffort
		}
		if change.Skills == nil {
			change.Skills = append([]string{}, st.session.Skills...)
		}
		s.mu.Unlock()
		text := map[string]string{"set": "目标任务：" + strings.TrimSpace(change.Objective), "pause": "暂停目标任务", "resume": "继续目标任务", "clear": "清除目标任务"}[change.Action]
		return s.Send(owner, Request{Scope: change.Scope, Text: text, Model: change.Model, ReasoningEffort: change.ReasoningEffort, Skills: change.Skills, Access: change.Access, Goal: &change})
	}
	c, threadID, revision := st.client, st.session.ThreadID, st.goalRevision
	if c == nil || threadID == "" {
		s.mu.Unlock()
		return Session{}, kernel.BadAuthRequest("正在连接 Codex，请稍后再操作目标")
	}
	s.mu.Unlock()
	callCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	goal, err := nativeGoalMutation(callCtx, c, threadID, change, "user")
	if err != nil {
		return Session{}, kernel.BadAuthRequest("目标操作未成功，请检查本机 Codex 是否支持目标任务后重试")
	}
	s.mu.Lock()
	turnID := ""
	if st.client == c && st.session.ThreadID == threadID {
		if st.goalRevision == revision {
			st.session.Goal = goal
			st.goalRevision++
		}
		signalUpdate(st)
		turnID = st.turnID
		if err := s.save(key, st); err != nil {
			s.mu.Unlock()
			return Session{}, err
		}
	}
	s.mu.Unlock()
	if change.Action == "pause" && turnID != "" {
		if err := c.call(callCtx, "turn/interrupt", map[string]string{"threadId": threadID, "turnId": turnID}, nil); err != nil {
			s.mu.Lock()
			stillRunning := st.client == c && st.turnID != ""
			s.mu.Unlock()
			if stillRunning {
				return Session{}, kernel.BadAuthRequest("目标已暂停，当前回复暂未停止，请点击停止重试")
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return snapshot(st), nil
}

func signalUpdate(st *runState) {
	if st.updates != nil {
		select {
		case st.updates <- struct{}{}:
		default:
		}
	}
}

func (s *Service) goalNotification(st *runState, m wireMessage) bool {
	if m.Method != "thread/goal/updated" && m.Method != "thread/goal/cleared" {
		return false
	}
	var p struct {
		ThreadID string `json:"threadId"`
		Goal     *Goal  `json:"goal"`
	}
	if json.Unmarshal(m.Params, &p) == nil && p.ThreadID == st.session.ThreadID {
		st.session.Goal = p.Goal
		st.goalRevision++
		if err := s.save(st.key, st); err != nil {
			st.session.Error = "目标状态保存失败，请保留当前内容后重试"
		}
		signalUpdate(st)
	}
	return true
}

func (s *Service) pauseGoalOnExit(c *rpcClient, st *runState) {
	s.mu.Lock()
	active := st.session.Goal != nil && st.session.Goal.Status == "active"
	threadID, revision, requested := st.session.ThreadID, st.goalRevision, st.stopRequested
	s.mu.Unlock()
	if !active || threadID == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	origin := "automatic"
	if requested {
		origin = "user"
	}
	goal, err := nativeGoalMutation(ctx, c, threadID, GoalMutation{Action: "pause"}, origin)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err == nil {
		if st.goalRevision == revision {
			st.session.Goal = goal
			st.goalRevision++
		}
	} else {
		st.goalPauseFailed = true
	}
}
