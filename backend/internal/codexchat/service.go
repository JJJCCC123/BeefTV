package codexchat

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"infinite-canvas/backend/internal/agentconnect"
	"infinite-canvas/backend/internal/folderflow"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/skillhub"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

const defaultAccess = "full"

var ErrBusy = kernel.BadAuthRequest("当前对话正在回复，请等待或停止")

type Model struct {
	ID                        string                  `json:"id"`
	Model                     string                  `json:"model"`
	DisplayName               string                  `json:"displayName"`
	Default                   bool                    `json:"isDefault"`
	DefaultReasoningEffort    string                  `json:"defaultReasoningEffort,omitempty"`
	SupportedReasoningEfforts []ReasoningEffortOption `json:"supportedReasoningEfforts,omitempty"`
}
type ReasoningEffortOption struct {
	ReasoningEffort string `json:"reasoningEffort"`
	Description     string `json:"description"`
}
type Status struct {
	Ready                  bool    `json:"ready"`
	Executable             string  `json:"executable"`
	Models                 []Model `json:"models"`
	DefaultModel           string  `json:"defaultModel,omitempty"`
	DefaultReasoningEffort string  `json:"defaultReasoningEffort,omitempty"`
	Error                  string  `json:"error,omitempty"`
}
type Message struct {
	Role       string           `json:"role"`
	Text       string           `json:"text"`
	Error      string           `json:"error,omitempty"`
	Images     []Image          `json:"images,omitempty"`
	DispatchID string           `json:"dispatchId,omitempty"`
	UserInput  *UserInputRecord `json:"userInput,omitempty"`
}
type Approval struct {
	ID      string          `json:"id"`
	Method  string          `json:"method"`
	Details json.RawMessage `json:"details"`
}
type Session struct {
	ConversationID  string            `json:"conversationId"`
	Dispatches      []DispatchReceipt `json:"dispatches,omitempty"`
	ThreadID        string            `json:"threadId,omitempty"`
	Model           string            `json:"model,omitempty"`
	ReasoningEffort string            `json:"reasoningEffort,omitempty"`
	Messages        []Message         `json:"messages"`
	Skills          []string          `json:"skills"`
	Busy            bool              `json:"busy"`
	Progress        string            `json:"progress,omitempty"`
	Error           string            `json:"error,omitempty"`
	Approvals       []Approval        `json:"approvals"`
	UserInputs      []UserInput       `json:"userInputs,omitempty"`
	Access          string            `json:"access"`
	CanSteer        bool              `json:"canSteer"`
	Models          []Model           `json:"models,omitempty"`
	Goal            *Goal             `json:"goal,omitempty"`
}
type SkillInput struct {
	Name string
	Path string
}
type Request struct {
	Scope                  string        `json:"scope"`
	Text                   string        `json:"text"`
	Model                  string        `json:"model"`
	ReasoningEffort        string        `json:"reasoningEffort"`
	Skills                 []string      `json:"skills"`
	Images                 []string      `json:"images"`
	Access                 string        `json:"access"`
	Goal                   *GoalMutation `json:"-"`
	completion             chan<- Session
	dispatchID             string
	expectedConversationID string
}
type runState struct {
	key                string
	session            Session
	cancel             context.CancelFunc
	client             *rpcClient
	approvals          map[string]json.RawMessage
	turnID             string
	replyIndex         int
	steering           bool
	steerText          string
	permissionChoices  map[string]permissionChoice
	updates            chan struct{}
	goalRevision       uint64
	stopRequested      bool
	goalPauseFailed    bool
	inputResumePending bool
}
type Service struct {
	dispatchMu    sync.Mutex
	canvases      CanvasCatalog
	validateScope func(string, string) error
	mu            sync.Mutex
	root          string
	ctx           context.Context
	cancel        context.CancelFunc
	jobs          sync.WaitGroup
	states        map[string]*runState
	closed        bool
	status        *Status
	statusAt      time.Time
	resolveSkill  func(string, string) (string, error)
	executable    func() (string, error)
	workbuddy     func(string) (*exec.Cmd, error)
	canvasMCP     func(string, string) (agentconnect.LaunchSpec, func(), error)
	schedules     *scheduler
	folderFlows   *folderflow.Service
	turnLimit     time.Duration
}

// SetCanvasMCP is wired once by the desktop composition before serving requests.
func (s *Service) SetCanvasMCP(factory func(string, string) (agentconnect.LaunchSpec, func(), error)) {
	s.canvasMCP = factory
}

func New(dataDir string, resolve func(string, string) (string, error)) *Service {
	ctx, cancel := context.WithCancel(context.Background())
	return &Service{root: filepath.Join(dataDir, "codex-chat"), ctx: ctx, cancel: cancel, states: map[string]*runState{}, resolveSkill: resolve, executable: findExecutable, turnLimit: 30 * time.Minute}
}
func (s *Service) Close() { s.mu.Lock(); s.closed = true; s.cancel(); s.mu.Unlock(); s.jobs.Wait() }
func (s *Service) workspace() (string, error) {
	path := filepath.Join(s.root, "workspace")
	return path, os.MkdirAll(path, 0700)
}
func sessionKey(owner, scope string) (string, error) {
	if strings.TrimSpace(owner) == "" {
		return "", kernel.Forbidden("缺少工作区身份")
	}
	if len(scope) > 256 {
		return "", kernel.BadAuthRequest("对话范围无效")
	}
	sum := sha256.Sum256([]byte(owner + "\x00" + scope))
	return hex.EncodeToString(sum[:]), nil
}
func (s *Service) load(key string) (*runState, error) {
	if st := s.states[key]; st != nil {
		return st, nil
	}
	st := &runState{key: key, session: Session{Messages: []Message{}, Approvals: []Approval{}, Access: defaultAccess}, approvals: map[string]json.RawMessage{}}
	data, err := os.ReadFile(filepath.Join(s.root, key+".json"))
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	if err == nil {
		if err := json.Unmarshal(data, &st.session); err != nil {
			return nil, err
		}
	}
	st.session = idleSession(st.session)
	if st.session.ConversationID == "" {
		st.session.ConversationID = uuid.NewString()
	}
	s.states[key] = st
	return st, nil
}
func (s *Service) save(key string, st *runState) error {
	persisted := st.session
	// Pending RPC callbacks only exist in this process. Answers are saved as messages.
	persisted.UserInputs = nil
	data, err := json.Marshal(persisted)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(s.root, 0700); err != nil {
		return err
	}
	tmp := filepath.Join(s.root, key+".tmp")
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(s.root, key+".json"))
}
func snapshot(st *runState) Session {
	result := st.session
	result.Messages = append([]Message{}, st.session.Messages...)
	for i := range result.Messages {
		result.Messages[i].UserInput = cloneUserInputRecord(result.Messages[i].UserInput)
	}
	result.Dispatches = append([]DispatchReceipt{}, st.session.Dispatches...)
	result.Approvals = append([]Approval{}, st.session.Approvals...)
	result.UserInputs = cloneUserInputs(st.session.UserInputs)
	if st.session.Goal != nil {
		goal := *st.session.Goal
		result.Goal = &goal
	}
	return result
}
func (s *Service) Session(owner, scope string) (Session, error) {
	key, err := s.scopeKey(owner, scope)
	if err != nil {
		return Session{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.load(key)
	if err != nil {
		return Session{}, err
	}
	return snapshot(st), nil
}
func (s *Service) Status(ctx context.Context) (Status, error) {
	s.mu.Lock()
	if s.status != nil && time.Since(s.statusAt) < time.Minute {
		v := *s.status
		s.mu.Unlock()
		return v, nil
	}
	s.mu.Unlock()
	if s.workbuddy != nil {
		return s.workBuddyStatus(ctx)
	}
	result := Status{Models: []Model{}}
	exe, err := s.executable()
	if err != nil {
		result.Error = "未找到本机 Codex CLI，请安装或将 codex 加入 PATH"
		return result, nil
	}
	result.Executable = exe
	cwd, err := s.workspace()
	if err != nil {
		return result, err
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	c, err := startClient(ctx, exe, cwd, nil)
	if err != nil {
		result.Error = "Codex 启动失败，请检查本机 CLI"
		return result, nil
	}
	defer c.close()
	var account struct {
		Account      json.RawMessage `json:"account"`
		RequiresAuth bool            `json:"requiresOpenaiAuth"`
	}
	if err := c.call(ctx, "account/read", map[string]any{"refreshToken": false}, &account); err != nil {
		result.Error = "无法读取 Codex 连接状态"
		return result, nil
	}
	result.Ready = !account.RequiresAuth || (len(account.Account) > 0 && string(account.Account) != "null")
	if !result.Ready {
		result.Error = "本机 Codex 尚未登录，请先在 Codex 中登录"
	}
	models, defaultModel, defaultEffort, err := readCodexModels(ctx, c, cwd)
	if err != nil {
		result.Error = safeError(err.Error())
		return result, nil
	}
	result.Models = models
	result.DefaultModel = defaultModel
	result.DefaultReasoningEffort = defaultEffort
	s.mu.Lock()
	s.status = &result
	s.statusAt = time.Now()
	s.mu.Unlock()
	return result, nil
}
func (s *Service) Send(owner string, req Request) (Session, error) {
	if req.Goal != nil {
		if s.workbuddy != nil {
			return Session{}, kernel.BadAuthRequest("原生目标任务仅支持 Codex")
		}
		if err := req.Goal.validate(); err != nil {
			return Session{}, err
		}
	}
	key, err := s.scopeKey(owner, req.Scope)
	if err != nil {
		return Session{}, err
	}
	req.Text = strings.TrimSpace(req.Text)
	if (req.Text == "" && len(req.Images) == 0) || len(req.Text) > 256<<10 || len(req.Skills) > 20 {
		return Session{}, kernel.BadAuthRequest("请输入消息（最多 256 KB，最多选择 20 个技能）")
	}
	if req.Access == "" {
		req.Access = defaultAccess
	}
	if req.Access != "read-only" && req.Access != "full" {
		return Session{}, kernel.BadAuthRequest("访问权限无效")
	}
	images, err := s.resolveImages(owner, req.Scope, req.Images)
	if err != nil {
		return Session{}, err
	}
	selected := []SkillInput{}
	for _, slug := range req.Skills {
		path, err := s.resolveSkill(owner, slug)
		if err != nil {
			return Session{}, err
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return Session{}, kernel.BadAuthRequest("技能文件不可读取，请刷新技能目录")
		}
		name := skillhub.ParseSkillMarkdown(data).TechnicalName
		if name == "" {
			name = slug
		}
		selected = append(selected, SkillInput{name, path})
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return Session{}, errors.New("工作区正在关闭")
	}
	st, err := s.load(key)
	if err != nil {
		return Session{}, err
	}
	if st.session.Busy || st.steering {
		return Session{}, ErrBusy
	}
	if req.expectedConversationID != "" && req.expectedConversationID != st.session.ConversationID {
		return Session{}, kernel.NewAppError(409, "目标已切换对话，请进入画布核对后发送")
	}
	previous := snapshot(st)
	ctx, cancel := context.WithTimeout(s.ctx, s.turnLimit)
	if s.workbuddy == nil {
		cancel()
		ctx, cancel = context.WithCancel(s.ctx)
	}
	st.cancel = cancel
	st.updates = make(chan struct{}, 1)
	st.stopRequested = false
	st.goalPauseFailed = false
	st.session.Busy = true
	st.session.Error = ""
	st.session.Progress = "正在连接 " + s.name()
	st.session.Access = req.Access
	st.session.CanSteer = false
	st.session.Skills = append([]string{}, req.Skills...)
	st.session.Messages = append(st.session.Messages, Message{Role: "user", Text: req.Text, Images: images, DispatchID: req.dispatchID}, Message{Role: "assistant"})
	st.replyIndex = len(st.session.Messages) - 1
	if err := s.save(key, st); err != nil {
		cancel()
		st.session, st.cancel = previous, nil
		return Session{}, err
	}
	s.jobs.Add(1)
	go func() { defer s.jobs.Done(); s.run(ctx, key, st, req, selected); cancel() }()
	return snapshot(st), nil
}
func (s *Service) Stop(owner, scope string) error {
	return s.stop(owner, scope, "")
}
func (s *Service) stop(owner, scope, expectedConversationID string) error {
	key, err := s.scopeKey(owner, scope)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.load(key)
	if err != nil {
		return err
	}
	if expectedConversationID != "" && expectedConversationID != st.session.ConversationID {
		return kernel.NewAppError(409, "目标已切换对话，请进入画布核对后停止")
	}
	if st.cancel != nil {
		st.stopRequested = true
		st.cancel()
	}
	return nil
}
func (s *Service) Reset(owner, scope string) (Session, error) {
	s.dispatchMu.Lock()
	defer s.dispatchMu.Unlock()
	key, err := s.scopeKey(owner, scope)
	if err != nil {
		return Session{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.load(key)
	if err != nil {
		return Session{}, err
	}
	if st.session.Busy || st.steering {
		return Session{}, kernel.BadAuthRequest("请先停止当前回复")
	}
	return s.replaceSession(key, st, Session{Messages: []Message{}, Approvals: []Approval{}, Access: st.session.Access})
}
func (s *Service) Decide(owner, scope, id string, accept bool) error {
	key, err := s.scopeKey(owner, scope)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	st, err := s.load(key)
	if err != nil {
		return err
	}
	raw := st.approvals[id]
	if len(raw) == 0 || st.client == nil {
		return kernel.BadAuthRequest("此确认已失效")
	}
	if s.workbuddy != nil {
		return s.decideWorkBuddy(st, id, accept)
	}
	method := ""
	for _, a := range st.session.Approvals {
		if a.ID == id {
			method = a.Method
			break
		}
	}
	if method == "" {
		return kernel.BadAuthRequest("此确认已失效")
	}
	if err := st.client.write(map[string]any{"id": raw, "result": codexApprovalResult(method, accept)}); err != nil {
		return err
	}
	delete(st.approvals, id)
	items := []Approval{}
	for _, a := range st.session.Approvals {
		if a.ID != id {
			items = append(items, a)
		}
	}
	st.session.Approvals = items
	return nil
}
