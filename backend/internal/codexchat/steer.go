package codexchat

import (
	"context"
	"infinite-canvas/backend/internal/kernel"
	"strings"
	"time"
)

// Steer targets the active turn explicitly; a completed turn never becomes a
// second paid submission just because the UI's last poll was stale.
func (s *Service) Steer(ctx context.Context, owner string, req Request) (Session, error) {
	key, err := s.scopeKey(owner, req.Scope)
	if err != nil {
		return Session{}, err
	}
	req.Text = strings.TrimSpace(req.Text)
	if (req.Text == "" && len(req.Images) == 0) || len(req.Text) > 256<<10 || len(req.Skills) > 0 {
		return Session{}, kernel.BadAuthRequest("补充消息格式无效；技能请在下一轮选择")
	}
	images, err := s.resolveImages(owner, req.Scope, req.Images)
	if err != nil {
		return Session{}, err
	}
	s.mu.Lock()
	st, err := s.load(key)
	if err != nil {
		s.mu.Unlock()
		return Session{}, err
	}
	if !st.session.CanSteer || st.client == nil || st.turnID == "" || st.steering {
		s.mu.Unlock()
		return Session{}, kernel.BadAuthRequest("当前回复暂不能追加，请保留内容稍后发送")
	}
	if req.expectedConversationID != "" && req.expectedConversationID != st.session.ConversationID {
		s.mu.Unlock()
		return Session{}, kernel.NewAppError(409, "目标已切换对话，请进入画布核对后发送")
	}
	c, threadID, turnID := st.client, st.session.ThreadID, st.turnID
	st.steering = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		st.steering = false
		if st.steerText != "" {
			st.session.Messages[st.replyIndex].Text += st.steerText
			st.steerText = ""
			_ = s.save(key, st)
		}
	}()
	input := []map[string]any{}
	if req.Text != "" {
		input = append(input, map[string]any{"type": "text", "text": req.Text})
	}
	for _, image := range images {
		path, e := s.imagePath(key, image.ID)
		if e != nil {
			return Session{}, e
		}
		input = append(input, map[string]any{"type": "localImage", "path": path})
	}
	callCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := c.call(callCtx, "turn/steer", map[string]any{"threadId": threadID, "expectedTurnId": turnID, "input": input}, nil); err != nil {
		return Session{}, &kernel.AppError{Status: 409, Code: 409, Reason: "dispatch_uncertain", Message: "追加结果尚未确认，回复可能已结束；请保留内容并核对原对话"}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st.session.Messages = append(st.session.Messages, Message{Role: "user", Text: req.Text, Images: images, DispatchID: req.dispatchID})
	// Keep streaming to the assistant, never to the newly appended user message.
	if st.session.Busy || st.steerText != "" {
		st.session.Messages = append(st.session.Messages, Message{Role: "assistant", Text: st.steerText})
		st.replyIndex = len(st.session.Messages) - 1
	}
	st.steerText = ""
	if err := s.save(key, st); err != nil {
		return Session{}, err
	}
	return snapshot(st), nil
}
