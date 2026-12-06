package codexchat

import (
	"encoding/json"
	"infinite-canvas/backend/internal/kernel"
	"strings"
)

const userInputMethod = "item/tool/requestUserInput"

const userInputInstructions = " 需要用户作创作选择时使用 request_user_input，保留用户答复后再执行依赖它的步骤。选项不默认代答，完全访问不代表用户已选定形象或音色。需要展示候选图时，在对应选项 description 中附上 ![候选名称](resource:实际资源ID)，只能引用已生成且属于当前工作区的图片资源，不能捏造ID、使用本地文件路径或外部URL。无参考图时先按任务授权准备候选；用户选‘换一个’时结合其补充调整，不能当成确认。"

type UserInputOption struct {
	Label       string `json:"label"`
	Description string `json:"description"`
}

type UserInputQuestion struct {
	ID       string            `json:"id"`
	Header   string            `json:"header"`
	Question string            `json:"question"`
	Options  []UserInputOption `json:"options,omitempty"`
	IsOther  bool              `json:"isOther,omitempty"`
	IsSecret bool              `json:"isSecret,omitempty"`
}

type UserInput struct {
	ID         string              `json:"id"`
	ThreadID   string              `json:"threadId"`
	TurnID     string              `json:"turnId"`
	ItemID     string              `json:"itemId"`
	IsBlocking bool                `json:"isBlocking"`
	Questions  []UserInputQuestion `json:"questions"`
}

type UserInputAnswer struct {
	Answers []string `json:"answers"`
}

type UserInputReply struct {
	Scope          string                     `json:"scope"`
	ConversationID string                     `json:"conversationId"`
	ID             string                     `json:"id"`
	Answers        map[string]UserInputAnswer `json:"answers"`
}

// A durable, non-secret receipt. Pending callbacks are deliberately not persisted.
type UserInputRecord struct {
	Questions []UserInputQuestion        `json:"questions"`
	Answers   map[string]UserInputAnswer `json:"answers"`
}

func cloneQuestions(questions []UserInputQuestion) []UserInputQuestion {
	result := append([]UserInputQuestion{}, questions...)
	for i := range result {
		result[i].Options = append([]UserInputOption{}, result[i].Options...)
	}
	return result
}

func cloneUserInputs(inputs []UserInput) []UserInput {
	result := append([]UserInput{}, inputs...)
	for i := range result {
		result[i].Questions = cloneQuestions(result[i].Questions)
	}
	return result
}

func cloneUserInputRecord(record *UserInputRecord) *UserInputRecord {
	if record == nil {
		return nil
	}
	result := &UserInputRecord{Questions: cloneQuestions(record.Questions), Answers: map[string]UserInputAnswer{}}
	for id, answer := range record.Answers {
		result.Answers[id] = UserInputAnswer{Answers: append([]string{}, answer.Answers...)}
	}
	return result
}

func (st *runState) notifyInputChange() {
	select {
	case st.updates <- struct{}{}:
	default:
	}
}

func (s *Service) requestUserInput(st *runState, m wireMessage) {
	var input UserInput
	valid := len(m.Params) <= 128<<10 && json.Unmarshal(m.Params, &input) == nil &&
		input.ThreadID == st.session.ThreadID && input.TurnID != "" && input.ItemID != "" &&
		len(input.Questions) > 0 && len(input.Questions) <= 12 && !st.stopRequested
	seen := map[string]bool{}
	for _, q := range input.Questions {
		if strings.TrimSpace(q.ID) == "" || strings.TrimSpace(q.Question) == "" || seen[q.ID] {
			valid = false
		}
		seen[q.ID] = true
		labels := map[string]bool{}
		for _, option := range q.Options {
			if strings.TrimSpace(option.Label) == "" || labels[option.Label] {
				valid = false
			}
			labels[option.Label] = true
		}
	}
	if !valid {
		_ = st.client.write(map[string]any{"id": m.ID, "error": map[string]any{"code": -32602, "message": "选择请求无效或不属于当前对话，请重新询问"}})
		return
	}
	input.ID = string(m.ID)
	for _, pending := range st.session.UserInputs {
		if pending.ID == input.ID {
			return
		}
	}
	st.session.UserInputs = append(st.session.UserInputs, input)
	if st.replyIndex >= 0 && st.replyIndex < len(st.session.Messages) && st.session.Messages[st.replyIndex].Text == "" {
		st.session.Messages[st.replyIndex].Text = "请在弹窗中确认本次选择。"
	}
	st.session.Progress = "等待你选择"
	st.notifyInputChange()
}

func (st *runState) removeUserInput(id string) {
	for i, input := range st.session.UserInputs {
		if input.ID == id {
			st.session.UserInputs = append(st.session.UserInputs[:i], st.session.UserInputs[i+1:]...)
			break
		}
	}
	st.notifyInputChange()
}

func (s *Service) AnswerUserInput(owner string, reply UserInputReply) (Session, error) {
	key, err := s.scopeKey(owner, reply.Scope)
	if err != nil {
		return Session{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.load(key)
	if err != nil {
		return Session{}, err
	}
	if reply.ConversationID == "" || reply.ConversationID != st.session.ConversationID ||
		st.client == nil || !st.session.Busy || st.stopRequested {
		return Session{}, kernel.BadAuthRequest("此选择已失效，请回到原对话核对")
	}
	var input *UserInput
	for _, pending := range st.session.UserInputs {
		if pending.ID == reply.ID {
			value := pending
			input = &value
			break
		}
	}
	if input == nil {
		return Session{}, kernel.BadAuthRequest("此选择已提交或已失效")
	}
	if err := validateUserInputAnswers(*input, reply.Answers); err != nil {
		return Session{}, err
	}
	if err := st.client.write(map[string]any{"id": json.RawMessage(input.ID), "result": map[string]any{"answers": reply.Answers}}); err != nil {
		return Session{}, kernel.BadAuthRequest("选择回传失败，请检查原对话是否仍在运行")
	}
	if !input.IsBlocking {
		// Async questions can outlive their originating turn. Keep the connection
		// until Codex starts its continuation (or the normal execution limit).
		st.inputResumePending = true
	}
	st.removeUserInput(input.ID)
	record := &UserInputRecord{Answers: map[string]UserInputAnswer{}}
	lines := []string{}
	for _, q := range input.Questions {
		if q.IsSecret {
			lines = append(lines, "已提交私密答复")
			continue
		}
		record.Questions = append(record.Questions, q)
		record.Answers[q.ID] = reply.Answers[q.ID]
		lines = append(lines, q.Question+"\n选择："+reply.Answers[q.ID].Answers[0])
	}
	st.session.Messages = append(st.session.Messages, Message{Role: "user", Text: strings.Join(lines, "\n\n"), UserInput: record})
	if input.IsBlocking && st.turnID != "" {
		st.session.Messages = append(st.session.Messages, Message{Role: "assistant"})
		st.replyIndex = len(st.session.Messages) - 1
	}
	st.session.Progress = "已提交选择，正在继续"
	if err := s.save(key, st); err != nil {
		return Session{}, kernel.BadAuthRequest("选择已回传，但对话记录保存失败，请保留当前内容")
	}
	return snapshot(st), nil
}

func validateUserInputAnswers(input UserInput, answers map[string]UserInputAnswer) error {
	if len(answers) != len(input.Questions) {
		return kernel.BadAuthRequest("请回答全部问题")
	}
	for _, q := range input.Questions {
		answer := answers[q.ID].Answers
		if len(answer) != 1 || strings.TrimSpace(answer[0]) == "" || len(answer[0]) > 16<<10 {
			return kernel.BadAuthRequest("请选择或填写有效答复")
		}
		if len(q.Options) > 0 && !q.IsOther {
			found := false
			for _, option := range q.Options {
				found = found || option.Label == answer[0]
			}
			if !found {
				return kernel.BadAuthRequest("请选择问题中提供的选项")
			}
		}
	}
	return nil
}
