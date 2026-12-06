// Package pluginruntime owns the lifetime of bundled local workflow processes.
// Business rules remain in the plugin; canvas documents remain authoritative.
package pluginruntime

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"infinite-canvas/backend/internal/assistantruntime"
)

type Documents interface {
	UserCanvasProject(string, string) (json.RawMessage, error)
}
type SkillPaths interface {
	ManagerSkillPath(string, string) (string, error)
}
type Request struct {
	Action      string          `json:"action"`
	CanvasID    string          `json:"canvasId"`
	OperationID string          `json:"operationId"`
	Stage       string          `json:"stage,omitempty"`
	Kind        string          `json:"kind,omitempty"`
	Value       json.RawMessage `json:"value,omitempty"`
}
type Status struct {
	Running  bool            `json:"running"`
	Stopping bool            `json:"stopping"`
	Error    string          `json:"error,omitempty"`
	Result   json.RawMessage `json:"result,omitempty"`
}
type Execution struct {
	host    *Host
	status  Status
	input   io.WriteCloser
	done    chan struct{}
	cancel  context.CancelFunc
	request string
}

func (p *Execution) Done() <-chan struct{} { return p.done }
func (p *Execution) Status() Status {
	p.host.mu.Lock()
	defer p.host.mu.Unlock()
	return p.status
}

type Host struct {
	mu                   sync.Mutex
	active               map[string]*Execution
	settings             map[string]*Execution
	documents            Documents
	skills               SkillPaths
	dataDir, node, entry string
	closed               bool
}

func New(documents Documents, skills SkillPaths, dataDir, node, entry string) *Host {
	return &Host{active: map[string]*Execution{}, settings: map[string]*Execution{}, documents: documents, skills: skills, dataDir: dataDir, node: node, entry: entry}
}
func (h *Host) key(user, canvas string) string { return user + "\x00" + canvas }
func (h *Host) Active(user string) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	result := []string{}
	for key, p := range h.active {
		if p.status.Running && strings.HasPrefix(key, user+"\x00") {
			result = append(result, strings.TrimPrefix(key, user+"\x00"))
		}
	}
	return result
}
func (h *Host) Status(user, canvas string) (Status, error) {
	if _, err := h.documents.UserCanvasProject(user, canvas); err != nil {
		return Status{}, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if p := h.active[h.key(user, canvas)]; p != nil {
		return p.status, nil
	}
	return Status{}, nil
}
func (h *Host) Stop(user, canvas string) error {
	if _, err := h.documents.UserCanvasProject(user, canvas); err != nil {
		return err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if p := h.active[h.key(user, canvas)]; p != nil && p.status.Running {
		if p.input == nil {
			return errors.New("流程正在启动，请稍后停止")
		}
		if _, err := io.WriteString(p.input, "{\"stop\":true}\n"); err != nil {
			return err
		}
		p.status.Stopping = true
	}
	return nil
}

func (h *Host) Start(user string, request Request) (*Execution, error) {
	if strings.TrimSpace(request.OperationID) == "" || strings.TrimSpace(request.CanvasID) == "" {
		return nil, errors.New("缺少画布或操作身份")
	}
	if request.Action != "run" && request.Action != "load" && request.Action != "configure" && request.Action != "h3-options" && request.Action != "video-options" {
		return nil, errors.New("未知流程操作")
	}
	if _, err := h.documents.UserCanvasProject(user, request.CanvasID); err != nil {
		return nil, err
	}
	roots := map[string]string{}
	for _, slug := range []string{"manju-hit-redraw", "manju-initial-canvas", "ability-shot-analysis", "daju-video"} {
		path, err := h.skills.ManagerSkillPath(user, slug)
		if err != nil {
			if slug == "daju-video" {
				continue // required only when an actual node selects APP H3
			}
			return nil, errors.New("流程需要已安装的技能：" + slug)
		}
		roots[slug] = filepath.Dir(path)
	}
	if info, err := os.Stat(h.entry); err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("缺少随包固定流程，请使用完整安装包")
	}
	key := h.key(user, request.CanvasID)
	// Reading options and changing the next video route must not replace or
	// block the canvas runner. The plugin retains accepted task identities and
	// uses revision checks when applying settings to the live document.
	settings := request.Action == "video-options" || request.Action == "h3-options" ||
		(request.Action == "configure" && (request.Kind == "video" || request.Kind == "release-video-memory"))
	readOptions := request.Action == "video-options" || request.Action == "h3-options"
	identity := request
	if readOptions {
		key += "\x00" + request.Action
		identity.OperationID = "" // identical readers share the in-flight result
	}
	requestJSON, err := json.Marshal(identity)
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return nil, errors.New("工作区正在关闭")
	}
	processes := h.active
	if settings {
		processes = h.settings
	}
	if previous := processes[key]; previous != nil && previous.request == string(requestJSON) && (!readOptions || previous.status.Running) {
		h.mu.Unlock()
		return previous, nil
	}
	if previous := processes[key]; previous != nil && previous.status.Running {
		h.mu.Unlock()
		if settings {
			return nil, errors.New("通道配置正在处理中，请稍后重试")
		}
		return nil, errors.New("当前画布流程正在运行，请查看原进度")
	}
	if !settings && h.settings[key] != nil && h.settings[key].status.Running {
		h.mu.Unlock()
		return nil, errors.New("通道配置正在处理中，请保存完成后再执行")
	}
	ctx, cancel := context.WithCancel(context.Background())
	p := &Execution{host: h, status: Status{Running: true}, done: make(chan struct{}), cancel: cancel, request: string(requestJSON)}
	processes[key] = p
	h.mu.Unlock()
	boot := map[string]any{"request": request, "skills": roots, "dataDir": h.dataDir}
	raw, _ := json.Marshal(boot)
	// The process is independent of the HTTP request and of mounted React pages.
	node := h.node
	if node == "" {
		node = "node" // development only; desktop uses the bundled interpreter
	}
	cmd := exec.CommandContext(ctx, node, h.entry)
	assistantruntime.ConfigureHostProcess(cmd)
	configureProcessTree(cmd)
	cmd.Cancel = func() error { return terminateProcessTree(cmd.Process) }
	cmd.WaitDelay = 5 * time.Second
	cmd.Dir = filepath.Dir(h.entry)
	input, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		h.finish(p, "无法连接流程输入")
		return nil, err
	}
	output := &limitedResult{}
	cmd.Stdout = output
	cmd.Stderr = io.Discard
	if err = cmd.Start(); err != nil {
		cancel()
		input.Close()
		h.finish(p, "无法启动本地流程运行器")
		return nil, err
	}
	h.mu.Lock()
	p.input = input
	h.mu.Unlock()
	if _, err = input.Write(append(raw, '\n')); err != nil {
		cancel()
		_ = cmd.Wait()
		h.finish(p, "无法启动流程")
		return nil, err
	}
	go func() {
		defer cancel()
		err := cmd.Wait()
		_ = input.Close()
		message := ""
		var reply struct {
			Result  json.RawMessage `json:"result"`
			Failure *struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"failure"`
		}
		decoded := json.Unmarshal(output.Bytes(), &reply) == nil
		if err != nil {
			message = "流程已停止，请查看对应步骤的失败原因"
			if decoded && reply.Failure != nil && reply.Failure.Code != "" && reply.Failure.Message != "" {
				message = reply.Failure.Message
			}
		}
		if (request.Action == "h3-options" || request.Action == "video-options" || request.Action == "configure") && err == nil {
			if decoded {
				h.mu.Lock()
				p.status.Result = reply.Result
				h.mu.Unlock()
			}
		}
		h.finish(p, message)
	}()
	return p, nil
}

// Only explicit option/configuration receipts and authored public failures are
// returned to the UI. Raw stderr and model output never become an API response.
type limitedResult struct{ bytes.Buffer }

func (b *limitedResult) Write(p []byte) (int, error) {
	if b.Len() < 1<<20 {
		_, _ = b.Buffer.Write(p[:min(len(p), (1<<20)-b.Len())])
	}
	return len(p), nil
}
func (h *Host) Close() {
	h.mu.Lock()
	h.closed = true
	done := []<-chan struct{}{}
	processes := make([]*Execution, 0, len(h.active)+len(h.settings))
	for _, p := range h.active {
		processes = append(processes, p)
	}
	for _, p := range h.settings {
		processes = append(processes, p)
	}
	for _, p := range processes {
		if p.status.Running {
			done = append(done, p.done)
		}
		if p.cancel != nil {
			p.cancel()
		}
	}
	h.mu.Unlock()
	for _, completed := range done {
		<-completed
	}
}
func (h *Host) finish(p *Execution, message string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	p.status.Running = false
	p.status.Error = message
	p.input = nil
	close(p.done)
}
