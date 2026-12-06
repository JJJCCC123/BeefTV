package codexchat

import (
	"encoding/json"
	"infinite-canvas/backend/internal/kernel"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
)

const historyTimestamp = "20060102-150405.000000000"

type HistoryItem struct {
	ID           string    `json:"id"`
	Title        string    `json:"title"`
	UpdatedAt    time.Time `json:"updatedAt"`
	MessageCount int       `json:"messageCount"`
	Current      bool      `json:"current"`
	Unavailable  bool      `json:"unavailable,omitempty"`
}

type HistoryPage struct {
	Items    []HistoryItem `json:"items"`
	Total    int           `json:"total"`
	Page     int           `json:"page"`
	PageSize int           `json:"pageSize"`
}

func validHistoryID(key, id string) bool {
	if id == key {
		return true
	}
	if !strings.HasPrefix(id, key+"-") {
		return false
	}
	stamp := strings.TrimPrefix(id, key+"-")
	parsed, err := time.Parse(historyTimestamp, stamp)
	return err == nil && parsed.Format(historyTimestamp) == stamp
}

func idleSession(session Session) Session {
	session.Busy, session.CanSteer = false, false
	session.Approvals = []Approval{}
	session.UserInputs = nil
	session.Progress = ""
	if session.Access == "" {
		session.Access = defaultAccess
	}
	return session
}

func (s *Service) readHistory(key, id string) (Session, error) {
	if !validHistoryID(key, id) {
		return Session{}, kernel.NotFound("未找到这条历史对话")
	}
	path := filepath.Join(s.root, id+".json")
	info, err := os.Lstat(path)
	if os.IsNotExist(err) || err == nil && !info.Mode().IsRegular() {
		return Session{}, kernel.NotFound("未找到这条历史对话")
	}
	if err != nil {
		return Session{}, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return Session{}, err
	}
	var session Session
	if json.Unmarshal(data, &session) != nil || session.Messages == nil {
		return Session{}, kernel.BadAuthRequest("这条历史对话暂不可读取")
	}
	return idleSession(session), nil
}

func historyTitle(session Session) string {
	for _, message := range session.Messages {
		if message.Role != "user" {
			continue
		}
		title := []rune(strings.Join(strings.Fields(message.Text), " "))
		if len(title) > 80 {
			return string(title[:80]) + "…"
		}
		if len(title) > 0 {
			return string(title)
		}
		if len(message.Images) > 0 {
			return "图片对话"
		}
	}
	return "未命名对话"
}

// History only enumerates snapshots saved by BeefTV for this owner and scope.
func (s *Service) History(owner, scope string, page, pageSize int) (HistoryPage, error) {
	key, err := s.scopeKey(owner, scope)
	if err != nil {
		return HistoryPage{}, err
	}
	if page < 1 || pageSize < 1 || pageSize > 50 {
		return HistoryPage{}, kernel.BadAuthRequest("历史对话分页无效")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	result := HistoryPage{Items: []HistoryItem{}, Page: page, PageSize: pageSize}
	entries, err := os.ReadDir(s.root)
	if os.IsNotExist(err) {
		return result, nil
	}
	if err != nil {
		return result, err
	}
	candidates := []HistoryItem{}
	for _, entry := range entries {
		id := strings.TrimSuffix(entry.Name(), ".json")
		if !strings.HasSuffix(entry.Name(), ".json") || !validHistoryID(key, id) {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			return result, err
		}
		candidates = append(candidates, HistoryItem{ID: id, UpdatedAt: info.ModTime(), Current: id == key})
	}
	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].Current != candidates[j].Current {
			return candidates[i].Current
		}
		if candidates[i].UpdatedAt.Equal(candidates[j].UpdatedAt) {
			return candidates[i].ID > candidates[j].ID
		}
		return candidates[i].UpdatedAt.After(candidates[j].UpdatedAt)
	})
	seenThreads := map[string]bool{}
	for _, item := range candidates {
		var session Session
		var readErr error
		if st := s.states[key]; item.Current && st != nil {
			session = snapshot(st)
		} else {
			session, readErr = s.readHistory(key, item.ID)
		}
		if readErr != nil {
			item.Title, item.Unavailable = "记录暂不可读", true
		} else {
			if len(session.Messages) == 0 || session.ThreadID != "" && seenThreads[session.ThreadID] {
				continue
			}
			if session.ThreadID != "" {
				seenThreads[session.ThreadID] = true
			}
			item.Title, item.MessageCount = historyTitle(session), len(session.Messages)
		}
		// Division avoids overflow even for an excessively large page parameter.
		if result.Total/pageSize == page-1 {
			result.Items = append(result.Items, item)
		}
		result.Total++
	}
	return result, nil
}

func (s *Service) HistorySession(owner, scope, id string) (Session, error) {
	key, err := s.scopeKey(owner, scope)
	if err != nil {
		return Session{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if id == key {
		if st := s.states[key]; st != nil {
			return snapshot(st), nil
		}
	}
	return s.readHistory(key, id)
}

func (s *Service) RestoreHistory(owner, scope, id string) (Session, error) {
	s.dispatchMu.Lock()
	defer s.dispatchMu.Unlock()
	key, err := s.scopeKey(owner, scope)
	if err != nil {
		return Session{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return Session{}, kernel.BadAuthRequest("工作区正在关闭")
	}
	next, err := s.readHistory(key, id)
	if err != nil {
		return Session{}, err
	}
	st, err := s.load(key)
	if err != nil {
		return Session{}, err
	}
	if st.session.Busy || st.steering {
		return Session{}, ErrBusy
	}
	if id == key {
		return snapshot(st), nil
	}
	return s.replaceSession(key, st, next)
}

// Persist both snapshots before changing memory, so a failed switch loses no edits.
func (s *Service) replaceSession(key string, st *runState, next Session) (Session, error) {
	if next.ConversationID == "" {
		next.ConversationID = uuid.NewString()
	}
	if len(st.session.Messages) > 0 || len(st.session.Dispatches) > 0 {
		if err := s.save(key+"-"+time.Now().Format(historyTimestamp), st); err != nil {
			return Session{}, err
		}
	}
	if err := s.save(key, &runState{session: next}); err != nil {
		return Session{}, err
	}
	st.session = next
	return snapshot(st), nil
}
