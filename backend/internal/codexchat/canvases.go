package codexchat

import (
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"os"
	"strings"
	"time"
)

type CanvasCatalog interface {
	LocalChatCanvases(owner, query, folderID string, offset, limit int) ([]model.CanvasProject, int64, error)
	CanvasProjectMetadata(owner, id string) (*model.CanvasProject, error)
}

type CanvasConversation struct {
	CanvasID       string    `json:"canvasId"`
	Title          string    `json:"title"`
	ConversationID string    `json:"conversationId"`
	Busy           bool      `json:"busy"`
	Progress       string    `json:"progress,omitempty"`
	Error          string    `json:"error,omitempty"`
	MessageCount   int       `json:"messageCount"`
	FolderID       string    `json:"folderId,omitempty"`
	Revision       int64     `json:"revision"`
	UpdatedAt      time.Time `json:"updatedAt"`
}

type CanvasConversationPage struct {
	Items    []CanvasConversation `json:"items"`
	Total    int64                `json:"total"`
	Page     int                  `json:"page"`
	PageSize int                  `json:"pageSize"`
}

func (s *Service) ConfigureCanvasControl(catalog CanvasCatalog, validate func(string, string) error) {
	s.canvases, s.validateScope = catalog, validate
}

func (s *Service) scopeKey(owner, scope string) (string, error) {
	if s.validateScope != nil {
		if err := s.validateScope(owner, scope); err != nil {
			return "", err
		}
	}
	return sessionKey(owner, scope)
}

func (s *Service) CanvasConversations(owner, query, folderID string, page, pageSize int) (CanvasConversationPage, error) {
	result := CanvasConversationPage{Items: []CanvasConversation{}, Page: page, PageSize: pageSize}
	if _, err := s.scopeKey(owner, "workspace"); err != nil {
		return result, err
	}
	if s.canvases == nil {
		return result, kernel.BadAuthRequest("当前工作区未接入画布列表")
	}
	if page < 1 || page > 1_000_000 || pageSize < 1 || pageSize > 50 || len(query) > 200 || len(folderID) > 80 {
		return result, kernel.BadAuthRequest("画布查询参数无效")
	}
	rows, total, err := s.canvases.LocalChatCanvases(owner, strings.TrimSpace(query), folderID, (page-1)*pageSize, pageSize)
	if err != nil {
		return result, err
	}
	result.Total = total
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, row := range rows {
		item := CanvasConversation{CanvasID: row.ID, Title: row.Title, FolderID: row.LibraryFolderID, Revision: row.Revision, UpdatedAt: row.UpdatedAt}
		key, err := sessionKey(owner, row.ID)
		if err != nil {
			return result, err
		}
		st, err := s.load(key)
		if err != nil {
			item.Error = "此画布对话记录暂不可读取"
		} else {
			item.ConversationID, item.Busy = st.session.ConversationID, st.session.Busy
			item.Progress, item.Error, item.MessageCount = st.session.Progress, st.session.Error, len(st.session.Messages)
		}
		result.Items = append(result.Items, item)
	}
	return result, nil
}

// ConversationSession also reads an archived target after its canvas starts a new chat.
// It never restores that archive or interrupts the current conversation.
func (s *Service) ConversationSession(owner, scope, conversationID string) (Session, error) {
	key, err := s.scopeKey(owner, scope)
	if err != nil {
		return Session{}, err
	}
	if conversationID == "" {
		return s.Session(owner, scope)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.load(key)
	if err != nil {
		return Session{}, err
	}
	if st.session.ConversationID == conversationID {
		return snapshot(st), nil
	}
	entries, err := os.ReadDir(s.root)
	if err != nil {
		return Session{}, err
	}
	for i := len(entries) - 1; i >= 0; i-- {
		id := strings.TrimSuffix(entries[i].Name(), ".json")
		if !strings.HasSuffix(entries[i].Name(), ".json") || id == key || !validHistoryID(key, id) {
			continue
		}
		// A damaged unrelated archive must not hide a readable target.
		session, readErr := s.readHistory(key, id)
		if readErr == nil && session.ConversationID == conversationID {
			return session, nil
		}
	}
	return Session{}, kernel.NotFound("原对话记录不可用，请进入画布检查历史")
}
