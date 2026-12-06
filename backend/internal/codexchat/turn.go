package codexchat

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

var errReplyTimedOut = errors.New("local chat reply timed out")

func (s *Service) run(ctx context.Context, key string, st *runState, req Request, selected []SkillInput) {
	var err error
	if s.workbuddy != nil {
		err = s.executeWorkBuddy(ctx, st, req, selected)
	} else {
		err = s.execute(ctx, st, req, selected)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st.client = nil
	st.cancel = nil
	st.turnID = ""
	st.session.CanSteer = false
	st.session.Busy = false
	st.session.Progress = ""
	st.session.Approvals = []Approval{}
	st.approvals = map[string]json.RawMessage{}
	st.session.UserInputs = nil
	st.inputResumePending = false
	st.permissionChoices = nil
	if err != nil {
		if errors.Is(ctx.Err(), context.Canceled) {
			st.session.Error = "回复已停止"
		} else if errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(err, errReplyTimedOut) {
			st.session.Error = s.name() + " 回复超时，可重试"
		} else {
			st.session.Error = strings.ReplaceAll(safeError(err.Error()), "Codex", s.name())
		}
	}
	if st.goalPauseFailed {
		st.session.Error = "回复已结束，但目标暂停尚未确认；继续前请检查目标状态"
	}
	if req.Goal != nil && (req.Goal.Action == "pause" || req.Goal.Action == "clear") && len(st.session.Messages) > 0 {
		last := st.session.Messages[len(st.session.Messages)-1]
		if last.Role == "assistant" && last.Text == "" {
			st.session.Messages = st.session.Messages[:len(st.session.Messages)-1]
		}
	}
	// Keep this reply's failure with the original record when a later turn clears
	// the current session error. Global receipts read this same message.
	if st.replyIndex >= 0 && st.replyIndex < len(st.session.Messages) && st.session.Messages[st.replyIndex].Role == "assistant" {
		st.session.Messages[st.replyIndex].Error = st.session.Error
	}
	if saveErr := s.save(key, st); saveErr != nil {
		st.session.Error = "对话保存失败，请保留当前内容后重试"
	}
	if req.completion != nil {
		req.completion <- snapshot(st)
	}
}
func safeError(message string) string {
	if strings.Contains(message, "user input continuation") {
		return "选择已回传，但 Codex 未继续，请在原对话补充指令"
	}
	if strings.Contains(message, "goal operation") {
		return "目标操作未成功，请检查本机 Codex 是否支持目标任务后重试"
	}
	// Error codes are useful; provider bodies and environment values are not.
	if strings.Contains(message, "401") || strings.Contains(message, "unauthorized") {
		return "Codex 授权失效，请在本机 Codex 中重新登录"
	}
	if strings.Contains(message, "429") || strings.Contains(message, "quota") {
		return "Codex 当前额度或请求频率受限，请稍后重试"
	}
	if strings.Contains(message, "model") {
		return "Codex 模型请求失败，请更换模型后重试"
	}
	return "Codex 回复失败，请检查本机 Codex 的连接或重试"
}
func (s *Service) execute(ctx context.Context, st *runState, req Request, selected []SkillInput) error {
	var limit <-chan time.Time
	var timer *time.Timer
	remaining, budgetStarted := s.turnLimit, time.Now()
	budgetPaused := false
	if req.Goal == nil {
		timer = time.NewTimer(remaining)
		defer timer.Stop()
		limit = timer.C
	}
	exe, err := s.executable()
	if err != nil {
		return err
	}
	cwd, err := s.workspace()
	if err != nil {
		return err
	}
	run := &codexExecution{completed: make(chan error, 16)}
	var c *rpcClient
	event := func(m wireMessage) {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.codexEvent(st, m, run)
	}
	c, err = startClient(ctx, exe, cwd, event)
	if err != nil {
		return err
	}
	releaseCanvas := func() {}
	defer func() { s.pauseGoalOnExit(c, st); c.close(); releaseCanvas() }()
	s.mu.Lock()
	st.client = c
	threadID := st.session.ThreadID
	s.mu.Unlock()
	params := map[string]any{"cwd": cwd, "sandbox": "read-only", "approvalPolicy": "on-request"}
	config := map[string]any{}
	config["features.default_mode_request_user_input"] = true
	if req.ReasoningEffort != "" {
		config["model_reasoning_effort"] = req.ReasoningEffort
	}
	if req.Access == "full" {
		params["sandbox"] = "danger-full-access"
		params["approvalPolicy"] = "never"
	}
	if s.canvasMCP != nil {
		spec, release, err := s.canvasMCP(req.Access, req.Scope)
		if err != nil {
			return err
		}
		releaseCanvas = release
		config["mcp_servers.beeftv"] = map[string]any{"command": spec.Command, "args": spec.Args, "env": spec.EnvMap()}
	}
	if len(config) > 0 {
		params["config"] = config
	}
	params["developerInstructions"] = localChatInstructions
	params["developerInstructions"] = params["developerInstructions"].(string) + userInputInstructions
	if req.Scope == "workspace" {
		params["developerInstructions"] = params["developerInstructions"].(string) + canvasControlInstructions
		if s.folderFlows != nil {
			params["developerInstructions"] = params["developerInstructions"].(string) + folderControlInstructions
		}
	}
	if req.Goal != nil && len(selected) > 0 {
		instructions := params["developerInstructions"].(string) + " 本次目标已选择以下技能，执行前读取其 SKILL.md，按需读取相对引用资料："
		for _, skill := range selected {
			instructions += "\n" + skill.Name + "：" + skill.Path
		}
		params["developerInstructions"] = instructions
	}
	if req.Scope != "" && req.Scope != "workspace" {
		params["developerInstructions"] = params["developerInstructions"].(string) + " 当前画布 ID：" + req.Scope + "。操作画布前先通过 MCP 读取该画布的当前状态。"
	}
	if req.Model != "" {
		params["model"] = req.Model
	}
	method := "thread/start"
	if threadID != "" {
		method = "thread/resume"
		params["threadId"] = threadID
		params["excludeTurns"] = true
	}
	requestCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	var started struct {
		Thread struct {
			ID string `json:"id"`
		} `json:"thread"`
		Model           string `json:"model"`
		ReasoningEffort string `json:"reasoningEffort"`
	}
	err = c.call(requestCtx, method, params, &started)
	cancel()
	if err != nil {
		return err
	}
	s.mu.Lock()
	st.session.ThreadID = started.Thread.ID
	if started.Model != "" {
		st.session.Model = started.Model
	}
	st.session.ReasoningEffort = started.ReasoningEffort
	st.session.Progress = "正在思考"
	s.mu.Unlock()
	// Give these externally created threads an identifiable desktop history title.
	{
		name := "BTV · 工作区对话"
		if req.Scope != "" && req.Scope != "workspace" {
			name = "BTV · 画布对话"
		}
		nameCtx, stop := context.WithTimeout(ctx, 5*time.Second)
		_ = c.call(nameCtx, "thread/name/set", map[string]string{"threadId": started.Thread.ID, "name": name}, nil)
		stop()
	}
	if req.Goal != nil {
		s.mu.Lock()
		revision := st.goalRevision
		s.mu.Unlock()
		goalCtx, stop := context.WithTimeout(ctx, 15*time.Second)
		goal, goalErr := nativeGoalMutation(goalCtx, c, started.Thread.ID, *req.Goal, "user")
		stop()
		if goalErr != nil {
			return errors.New("Codex goal operation failed")
		}
		s.mu.Lock()
		if st.goalRevision == revision {
			st.session.Goal = goal
			st.goalRevision++
		}
		err = s.save(st.key, st)
		s.mu.Unlock()
		if err != nil {
			return err
		}
		if req.Goal.Action == "pause" || req.Goal.Action == "clear" {
			return nil
		}
	} else {
		inputs := []map[string]any{{"type": "text", "text": req.Text}}
		for _, skill := range selected {
			inputs = append(inputs, map[string]any{"type": "skill", "name": skill.Name, "path": skill.Path})
		}
		for _, id := range req.Images {
			path, err := s.imagePath(st.key, id)
			if err != nil {
				return err
			}
			inputs = append(inputs, map[string]any{"type": "localImage", "path": path})
		}
		requestCtx, cancel = context.WithTimeout(ctx, 45*time.Second)
		var turn struct {
			Turn struct {
				ID string `json:"id"`
			} `json:"turn"`
		}
		turnParams := map[string]any{"threadId": started.Thread.ID, "input": inputs}
		if req.Model != "" {
			turnParams["model"] = req.Model
		}
		if req.ReasoningEffort != "" {
			turnParams["effort"] = req.ReasoningEffort
		}
		err = c.call(requestCtx, "turn/start", turnParams, &turn)
		cancel()
		if err != nil {
			return err
		}
		s.mu.Lock()
		if !run.finished {
			st.turnID = turn.Turn.ID
			st.session.CanSteer = true
		}
		s.mu.Unlock()
	}
	interrupt := func() {
		s.mu.Lock()
		turnID := st.turnID
		s.mu.Unlock()
		if turnID != "" {
			stopCtx, stop := context.WithTimeout(context.Background(), 2*time.Second)
			_ = c.call(stopCtx, "turn/interrupt", map[string]string{"threadId": started.Thread.ID, "turnId": turnID}, nil)
			stop()
		}
	}
	var resumeTimer *time.Timer
	var resumeLimit <-chan time.Time
	defer func() {
		if resumeTimer != nil {
			resumeTimer.Stop()
		}
	}()
	for {
		s.mu.Lock()
		active := st.session.Goal != nil && st.session.Goal.Status == "active"
		turnActive := st.turnID != ""
		waiting := len(st.session.UserInputs) > 0
		continuing := st.inputResumePending
		finished := run.finished
		failure := run.failure
		s.mu.Unlock()
		if failure != nil {
			return failure
		}
		if continuing && !turnActive && resumeTimer == nil {
			resumeTimer = time.NewTimer(45 * time.Second)
			resumeLimit = resumeTimer.C
		} else if !continuing && resumeTimer != nil {
			resumeTimer.Stop()
			resumeTimer, resumeLimit = nil, nil
		}
		if (finished || req.Goal != nil) && !active && !turnActive && !waiting && !continuing {
			return nil
		}
		if timer != nil && waiting != budgetPaused {
			if waiting {
				remaining -= time.Since(budgetStarted)
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				limit = nil
			} else {
				budgetStarted = time.Now()
				timer.Reset(max(remaining, 0))
				limit = timer.C
			}
			budgetPaused = waiting
		}
		select {
		case <-ctx.Done():
			interrupt()
			return ctx.Err()
		case <-limit:
			s.mu.Lock()
			active := st.session.Goal != nil && st.session.Goal.Status == "active"
			waiting := len(st.session.UserInputs) > 0
			s.mu.Unlock()
			if waiting {
				// Input arrived as the timer fired; pause rather than lose the callback.
				continue
			}
			if active {
				limit = nil
				continue
			}
			interrupt()
			return errReplyTimedOut
		case <-c.done:
			return errors.New("Codex 进程已退出")
		case <-resumeLimit:
			return errors.New("Codex user input continuation not received")
		case err := <-run.completed:
			if err != nil {
				return err
			}
		case <-st.updates:
		}
	}
}
