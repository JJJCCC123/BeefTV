package codexchat

import (
	"encoding/json"
	"errors"
)

type codexExecution struct {
	completed chan error
	finished  bool
	failure   error
	tools     map[string]string
}

// Called under Service.mu. Automatic goal turns use the same native thread.
func (s *Service) codexEvent(st *runState, m wireMessage, run *codexExecution) {
	if len(m.ID) > 0 {
		s.codexRequest(st, m)
		return
	}
	if s.goalNotification(st, m) {
		return
	}
	switch m.Method {
	case "serverRequest/resolved":
		var p struct {
			ThreadID  string          `json:"threadId"`
			RequestID json.RawMessage `json:"requestId"`
		}
		if json.Unmarshal(m.Params, &p) == nil && p.ThreadID == st.session.ThreadID {
			for _, input := range st.session.UserInputs {
				if input.ID == string(p.RequestID) {
					st.removeUserInput(input.ID)
					st.session.Messages = append(st.session.Messages, Message{Role: "assistant", Text: "之前的选择请求已结束，请以当前对话为准。"})
					break
				}
			}
		}
	case "model/rerouted":
		var p struct {
			ThreadID string `json:"threadId"`
			ToModel  string `json:"toModel"`
		}
		if json.Unmarshal(m.Params, &p) == nil && p.ThreadID == st.session.ThreadID && p.ToModel != "" {
			st.session.Model = p.ToModel
		}
	case "turn/started":
		var p struct {
			ThreadID string `json:"threadId"`
			Turn     struct {
				ID string `json:"id"`
			} `json:"turn"`
		}
		if json.Unmarshal(m.Params, &p) != nil || (p.ThreadID != "" && p.ThreadID != st.session.ThreadID) {
			return
		}
		if run.finished {
			st.session.Messages = append(st.session.Messages, Message{Role: "assistant"})
			st.replyIndex = len(st.session.Messages) - 1
		}
		run.finished = false
		run.failure = nil
		run.tools = nil
		st.inputResumePending = false
		st.turnID = p.Turn.ID
		st.session.CanSteer = p.Turn.ID != ""
		st.session.Progress = "正在思考"
	case "item/agentMessage/delta":
		var p struct {
			Delta string `json:"delta"`
		}
		if json.Unmarshal(m.Params, &p) == nil && len(st.session.Messages) > 0 {
			if st.steering {
				st.steerText += p.Delta
			} else {
				st.session.Messages[st.replyIndex].Text += p.Delta
			}
			st.session.Progress = "正在回复"
		}
	case "item/started", "item/completed":
		var p struct {
			ThreadID string `json:"threadId"`
			TurnID   string `json:"turnId"`
			Item     struct {
				ID   string `json:"id"`
				Type string `json:"type"`
			} `json:"item"`
		}
		if json.Unmarshal(m.Params, &p) != nil || run.finished ||
			(p.ThreadID != "" && p.ThreadID != st.session.ThreadID) ||
			(p.TurnID != "" && st.turnID != "" && p.TurnID != st.turnID) {
			return
		}
		progress := ""
		switch p.Item.Type {
		case "mcpToolCall":
			progress = "正在调用画布工具"
		case "dynamicToolCall":
			progress = "正在执行工具"
		case "commandExecution":
			progress = "正在执行已授权命令"
		case "reasoning":
			st.session.Progress = "正在思考"
		case "agentMessage":
			st.session.Progress = "正在回复"
		default:
			if m.Method == "item/started" {
				st.session.Progress = "正在处理"
			}
		}
		if progress != "" && m.Method == "item/started" {
			if run.tools == nil {
				run.tools = map[string]string{}
			}
			run.tools[p.Item.ID] = progress
		}
		if m.Method == "item/completed" && (progress != "" || p.Item.Type == "agentMessage") {
			delete(run.tools, p.Item.ID)
			st.session.Progress = "正在思考"
		}
		// Parallel tool calls may finish independently. Keep showing active work
		// until the last tool returns, then show model processing between calls.
		for _, active := range run.tools {
			st.session.Progress = active
			break
		}
	case "turn/completed":
		run.finished = true
		st.session.CanSteer = false
		st.turnID = ""
		var p struct {
			Turn struct {
				Status string `json:"status"`
				Error  *struct {
					Message string `json:"message"`
				} `json:"error"`
			} `json:"turn"`
		}
		_ = json.Unmarshal(m.Params, &p)
		var failure error
		if p.Turn.Error != nil {
			failure = errors.New(p.Turn.Error.Message)
		} else if p.Turn.Status == "failed" {
			failure = errors.New("Codex turn failed")
		}
		if err := s.save(st.key, st); err != nil {
			failure = err
		}
		run.failure = failure
		select {
		case run.completed <- failure:
		default:
		}
	}
}
