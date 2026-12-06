package codexchat

import (
	"context"
	"errors"
	"infinite-canvas/backend/internal/kernel"
	"strings"
	"time"
)

const canvasControlInstructions = ` 这里是全局对话。用户要求指挥某画布的助手时，先用 canvas_chat_list 查找真实目标，再用 canvas_chat_read / canvas_chat_send / canvas_chat_stop 操作该画布原对话，不自行重新创建替代对话。名称相同或范围不明确时请用户选择。“全部”要分页列清全部目标并逐个记录结果。仅在用户要求派发时发送，不能自动无限递归。每次派发提供唯一 operationId；同一次操作重试复用原值，结果不确定时先核对回执及原记录。sent 只表示已接收，不代表制作完成。failed / uncertain 必须如实说明，提示用户切到目标画布继续，不能假称成功或改用新编号自动补发。目标正在回复时只能按服务返回追加；不可追加时保留原文。停止回复不代表取消媒体生成。`

type DispatchReceipt struct {
	ID                   string    `json:"id"`
	CanvasID             string    `json:"canvasId"`
	CanvasTitle          string    `json:"canvasTitle"`
	SourceConversationID string    `json:"sourceConversationId"`
	ConversationID       string    `json:"conversationId"`
	Action               string    `json:"action"`
	Text                 string    `json:"text"`
	MessageIndex         int       `json:"messageIndex"`
	State                string    `json:"state"`
	Error                string    `json:"error,omitempty"`
	CreatedAt            time.Time `json:"createdAt"`
}

type DispatchInput struct {
	OperationID string `json:"operationId"`
	CanvasID    string `json:"canvasId"`
	Action      string `json:"action"`
	Text        string `json:"text"`
}

func (s *Service) saveReceipt(key string, receipt DispatchReceipt) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.load(key)
	if err != nil {
		return err
	}
	previous := append([]DispatchReceipt{}, st.session.Dispatches...)
	found := false
	for i := range st.session.Dispatches {
		if st.session.Dispatches[i].ID == receipt.ID {
			st.session.Dispatches[i], found = receipt, true
			break
		}
	}
	if !found {
		st.session.Dispatches = append(st.session.Dispatches, receipt)
	}
	if err := s.save(key, st); err != nil {
		st.session.Dispatches = previous
		return err
	}
	return nil
}

// Dispatch reuses the same Send/Steer/Stop as a canvas panel. A durable intent is
// saved before delivery; an uncertain attempt is reconciled, never auto-replayed.
func (s *Service) Dispatch(ctx context.Context, owner string, input DispatchInput) (DispatchReceipt, error) {
	input.OperationID, input.Text = strings.TrimSpace(input.OperationID), strings.TrimSpace(input.Text)
	if input.OperationID == "" || len(input.OperationID) > 160 || input.CanvasID == "" || input.CanvasID == "workspace" ||
		(input.Action != "send" && input.Action != "stop") || len(input.Text) > 256<<10 || input.Action == "send" && input.Text == "" {
		return DispatchReceipt{}, kernel.BadAuthRequest("请选择目标画布并提供有效的指令和操作编号")
	}
	key, err := s.scopeKey(owner, "workspace")
	if err != nil {
		return DispatchReceipt{}, err
	}
	if _, err := s.scopeKey(owner, input.CanvasID); err != nil {
		return DispatchReceipt{}, err
	}
	s.dispatchMu.Lock()
	defer s.dispatchMu.Unlock()
	parent, err := s.Session(owner, "workspace")
	if err != nil {
		return DispatchReceipt{}, err
	}
	if parent.Access != "full" {
		return DispatchReceipt{}, kernel.Forbidden("当前全局对话仅有只读访问权限")
	}
	for _, prior := range parent.Dispatches {
		if prior.ID != input.OperationID {
			continue
		}
		if prior.CanvasID != input.CanvasID || prior.Action != input.Action || prior.Text != input.Text {
			return DispatchReceipt{}, kernel.NewAppError(409, "同一操作编号不能用于不同指令")
		}
		if prior.State == "preparing" {
			prior.State, prior.Error = "uncertain", "上次派发尚未确认，请查看原对话；不会自动重复发送"
			if target, readErr := s.ConversationSession(owner, prior.CanvasID, prior.ConversationID); readErr == nil {
				for index, message := range target.Messages {
					if message.DispatchID == prior.SourceConversationID+"/"+prior.ID {
						prior.State, prior.Error, prior.MessageIndex = "sent", "", index
						break
					}
				}
			}
			if err := s.saveReceipt(key, prior); err != nil {
				return DispatchReceipt{}, err
			}
		}
		return prior, nil
	}
	target, err := s.Session(owner, input.CanvasID)
	if err != nil {
		return DispatchReceipt{}, err
	}
	receipt := DispatchReceipt{ID: input.OperationID, CanvasID: input.CanvasID, ConversationID: target.ConversationID,
		SourceConversationID: parent.ConversationID, Action: input.Action, Text: input.Text, MessageIndex: len(target.Messages), State: "preparing", CreatedAt: time.Now().UTC()}
	if s.canvases != nil {
		canvas, err := s.canvases.CanvasProjectMetadata(owner, input.CanvasID)
		if err != nil {
			return DispatchReceipt{}, err
		}
		receipt.CanvasTitle = canvas.Title
	}
	if err := s.saveReceipt(key, receipt); err != nil {
		return DispatchReceipt{}, err
	}
	if input.Action == "stop" {
		err = s.stop(owner, input.CanvasID, target.ConversationID)
	} else if target.Busy && !target.CanSteer {
		err = ErrBusy
	} else {
		req := Request{Scope: input.CanvasID, Text: input.Text, Model: target.Model, ReasoningEffort: target.ReasoningEffort,
			Skills: target.Skills, Access: target.Access, dispatchID: parent.ConversationID + "/" + input.OperationID, expectedConversationID: target.ConversationID}
		if len(target.Messages) == 0 {
			req.Model, req.ReasoningEffort, req.Skills, req.Access = parent.Model, parent.ReasoningEffort, parent.Skills, parent.Access
		}
		if target.Busy {
			req.Skills = nil // The active turn already has its selected skills.
			_, err = s.Steer(ctx, owner, req)
		} else {
			_, err = s.Send(owner, req)
		}
	}
	receipt.State = "sent"
	if err != nil {
		receipt.State, receipt.Error = "uncertain", "未能确认派发结果，请查看原对话后继续"
		var known *kernel.AppError
		if errors.As(err, &known) && known.Reason != "dispatch_uncertain" {
			receipt.State, receipt.Error = "failed", known.Message
		}
	}
	if saveErr := s.saveReceipt(key, receipt); saveErr != nil {
		return DispatchReceipt{}, kernel.NewAppError(500, "派发回执保存失败，请查看目标原对话，不要重复提交")
	}
	return receipt, nil
}
