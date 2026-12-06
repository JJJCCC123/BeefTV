package codexchat

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"infinite-canvas/backend/internal/kernel"
	"mime"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type workBuddySession struct {
	SessionID string `json:"sessionId"`
	Models    struct {
		Available []struct {
			ID   string `json:"modelId"`
			Name string `json:"name"`
		} `json:"availableModels"`
		Current string `json:"currentModelId"`
	} `json:"models"`
}

func (v workBuddySession) models() []Model {
	result := []Model{}
	for _, m := range v.Models.Available {
		result = append(result, Model{ID: m.ID, Model: m.ID, DisplayName: m.Name, Default: m.ID == v.Models.Current})
	}
	return result
}
func NewWorkBuddy(dataDir string, resolve func(string, string) (string, error)) *Service {
	s := New(dataDir, resolve)
	s.root = filepath.Join(dataDir, "workbuddy-chat")
	s.workbuddy = findWorkBuddy
	return s
}
func (s *Service) name() string {
	if s.workbuddy != nil {
		return "WorkBuddy"
	}
	return "Codex"
}
func (s *Service) startWorkBuddy(ctx context.Context, cwd string, event func(wireMessage)) (*rpcClient, error) {
	cmd, err := s.workbuddy(cwd)
	if err != nil {
		return nil, err
	}
	c, err := startRPC(cmd, event, true)
	if err != nil {
		return nil, err
	}
	initCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var hello struct {
		Protocol int `json:"protocolVersion"`
	}
	if err := c.call(initCtx, "initialize", map[string]any{"protocolVersion": 1, "clientInfo": map[string]string{"name": "beeftv", "version": "1"}, "clientCapabilities": map[string]any{}}, &hello); err != nil {
		c.close()
		return nil, err
	}
	if hello.Protocol != 1 {
		c.close()
		return nil, errors.New("WorkBuddy ACP 版本不支持")
	}
	return c, nil
}
func (s *Service) workBuddyStatus(ctx context.Context) (Status, error) {
	result := Status{Models: []Model{}}
	cwd, err := s.workspace()
	if err != nil {
		return result, err
	}
	cmd, err := s.workbuddy(cwd)
	if err != nil {
		result.Error = "未找到本机 WorkBuddy CLI 或 Node.js，请安装后重试"
		return result, nil
	}
	result.Executable = cmd.Path
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	c, err := s.startWorkBuddy(ctx, cwd, nil)
	if err != nil {
		result.Error = "WorkBuddy 连接失败，请检查本机安装后重试"
		return result, nil
	}
	defer c.close()
	var session workBuddySession
	if err := c.call(ctx, "session/new", map[string]any{"cwd": cwd, "mcpServers": []any{}}, &session); err != nil {
		result.Error = "WorkBuddy 会话不可用，请先在本机 WorkBuddy 登录后重试"
		return result, nil
	}
	result.Ready = true
	result.Models = session.models()
	result.DefaultModel = session.Models.Current
	s.mu.Lock()
	s.status = &result
	s.statusAt = time.Now()
	s.mu.Unlock()
	return result, nil
}
func (s *Service) executeWorkBuddy(ctx context.Context, st *runState, req Request, skills []SkillInput) error {
	cwd, err := s.workspace()
	if err != nil {
		return err
	}
	prompting := false
	event := func(m wireMessage) {
		s.mu.Lock()
		defer s.mu.Unlock()
		if len(m.ID) > 0 {
			s.workBuddyRequest(st, m)
			return
		}
		if m.Method != "session/update" || !prompting {
			return
		}
		var p struct {
			SessionID string `json:"sessionId"`
			Update    struct {
				Type    string `json:"sessionUpdate"`
				Content struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
				Title string `json:"title"`
			} `json:"update"`
		}
		if json.Unmarshal(m.Params, &p) != nil || p.SessionID != st.session.ThreadID {
			return
		}
		switch p.Update.Type {
		case "agent_message_chunk":
			if p.Update.Content.Type == "text" {
				st.session.Messages[st.replyIndex].Text += p.Update.Content.Text
				st.session.Progress = "正在回复"
			}
		case "tool_call", "tool_call_update":
			st.session.Progress = "正在使用工具"
		case "agent_thought_chunk":
			st.session.Progress = "正在思考"
		}
	}
	c, err := s.startWorkBuddy(ctx, cwd, event)
	if err != nil {
		return err
	}
	releaseCanvas := func() {}
	defer func() { c.close(); releaseCanvas() }()
	s.mu.Lock()
	st.client = c
	threadID := st.session.ThreadID
	s.mu.Unlock()
	method := "session/new"
	params := map[string]any{"cwd": cwd, "mcpServers": []any{}}
	if s.canvasMCP != nil {
		spec, release, err := s.canvasMCP(req.Access, req.Scope)
		if err != nil {
			return err
		}
		releaseCanvas = release
		env := []map[string]string{}
		for _, item := range spec.Env {
			env = append(env, map[string]string{"name": item.Key, "value": item.Value})
		}
		params["mcpServers"] = []any{map[string]any{"name": "beeftv", "command": spec.Command, "args": spec.Args, "env": env}}
	}
	if threadID != "" {
		method = "session/load"
		params["sessionId"] = threadID
	}
	callCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	var session workBuddySession
	err = c.call(callCtx, method, params, &session)
	cancel()
	if err != nil {
		return err
	}
	if session.SessionID == "" {
		session.SessionID = threadID
	}
	if session.SessionID == "" {
		return errors.New("WorkBuddy 未返回会话")
	}
	s.mu.Lock()
	st.session.ThreadID = session.SessionID
	st.session.Models = session.models()
	st.session.Model = session.Models.Current
	s.mu.Unlock()
	mode := "plan"
	if req.Access == "full" {
		mode = "fullAccess"
	}
	callCtx, cancel = context.WithTimeout(ctx, 15*time.Second)
	err = c.call(callCtx, "session/set_mode", map[string]string{"sessionId": session.SessionID, "modeId": mode}, nil)
	cancel()
	if err != nil {
		return err
	}
	if req.Model != "" && req.Model != session.Models.Current {
		callCtx, cancel = context.WithTimeout(ctx, 15*time.Second)
		err = c.call(callCtx, "session/set_model", map[string]string{"sessionId": session.SessionID, "modelId": req.Model}, nil)
		cancel()
		if err != nil {
			return err
		}
		s.mu.Lock()
		st.session.Model = req.Model
		s.mu.Unlock()
	}
	text := "你是 BeefTV 中的 WorkBuddy 助手，使用中文回复。保留当前会话上下文，使用已连接工具的实时结果；未经用户明确要求，不提交付费生成。所选技能的相对引用以技能原目录为准。\n"
	if req.Scope != "" && req.Scope != "workspace" {
		text += "当前画布 ID：" + req.Scope + "。\n"
	}
	prompt := []map[string]any{{"type": "text", "text": text + "\n" + req.Text}}
	for _, skill := range skills {
		data, err := os.ReadFile(skill.Path)
		if err != nil {
			return err
		}
		path := filepath.ToSlash(skill.Path)
		if !strings.HasPrefix(path, "/") {
			path = "/" + path
		}
		uri := (&url.URL{Scheme: "file", Path: path}).String()
		prompt = append(prompt, map[string]any{"type": "resource", "resource": map[string]any{"uri": uri, "mimeType": "text/markdown", "text": string(data)}})
	}
	for _, id := range req.Images {
		path, err := s.imagePath(st.key, id)
		if err != nil {
			return err
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		prompt = append(prompt, map[string]any{"type": "image", "mimeType": mime.TypeByExtension(filepath.Ext(path)), "data": base64.StdEncoding.EncodeToString(data)})
	}
	s.mu.Lock()
	prompting = true
	st.session.Progress = "正在思考"
	s.mu.Unlock()
	err = c.call(ctx, "session/prompt", map[string]any{"sessionId": session.SessionID, "prompt": prompt}, nil)
	if ctx.Err() != nil {
		_ = c.write(map[string]any{"method": "session/cancel", "params": map[string]string{"sessionId": session.SessionID}})
	}
	return err
}

type permissionChoice struct {
	Allow string
	Deny  string
}

func (s *Service) workBuddyRequest(st *runState, m wireMessage) {
	if st.client == nil {
		return
	}
	if m.Method != "session/request_permission" {
		_ = st.client.write(map[string]any{"id": m.ID, "error": map[string]any{"code": -32601, "message": "Unsupported client operation"}})
		return
	}
	var p struct {
		SessionID string `json:"sessionId"`
		ToolCall  struct {
			Title string `json:"title"`
			Kind  string `json:"kind"`
		} `json:"toolCall"`
		Options []struct {
			ID   string `json:"optionId"`
			Kind string `json:"kind"`
		} `json:"options"`
	}
	if json.Unmarshal(m.Params, &p) != nil || p.SessionID != st.session.ThreadID {
		_ = st.client.write(map[string]any{"id": m.ID, "result": map[string]any{"outcome": map[string]string{"outcome": "cancelled"}}})
		return
	}
	choice := permissionChoice{}
	for _, o := range p.Options {
		if o.Kind == "allow_once" {
			choice.Allow = o.ID
		}
		if o.Kind == "reject_once" {
			choice.Deny = o.ID
		}
	}
	id := string(m.ID)
	if st.permissionChoices == nil {
		st.permissionChoices = map[string]permissionChoice{}
	}
	st.permissionChoices[id] = choice
	st.approvals[id] = append(json.RawMessage{}, m.ID...)
	details, _ := json.Marshal(p.ToolCall)
	st.session.Approvals = append(st.session.Approvals, Approval{ID: id, Method: m.Method, Details: details})
	st.session.Progress = "等待你的确认"
}
func (s *Service) decideWorkBuddy(st *runState, id string, accept bool) error {
	choice := st.permissionChoices[id]
	option := choice.Deny
	if accept {
		option = choice.Allow
		if option == "" {
			return kernel.BadAuthRequest("此操作不支持单次允许，请使用 WorkBuddy 确认")
		}
	}
	outcome := map[string]string{"outcome": "cancelled"}
	if option != "" {
		outcome = map[string]string{"outcome": "selected", "optionId": option}
	}
	if err := st.client.write(map[string]any{"id": st.approvals[id], "result": map[string]any{"outcome": outcome}}); err != nil {
		return err
	}
	delete(st.approvals, id)
	delete(st.permissionChoices, id)
	items := []Approval{}
	for _, a := range st.session.Approvals {
		if a.ID != id {
			items = append(items, a)
		}
	}
	st.session.Approvals = items
	return nil
}
