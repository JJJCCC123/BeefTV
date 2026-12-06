package codexchat

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"infinite-canvas/backend/internal/mediatools"
	"io"
	"os/exec"
	"sync"
	"sync/atomic"
	"time"
)

type wireMessage struct {
	ID     json.RawMessage `json:"id,omitempty"`
	Method string          `json:"method,omitempty"`
	Params json.RawMessage `json:"params,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error,omitempty"`
}
type rpcClient struct {
	cmd     *exec.Cmd
	input   io.WriteCloser
	mu      sync.Mutex
	writeMu sync.Mutex
	pending map[string]chan wireMessage
	seq     atomic.Int64
	done    chan struct{}
	event   func(wireMessage)
	jsonrpc bool
}

func startClient(ctx context.Context, executable, cwd string, event func(wireMessage)) (*rpcClient, error) {
	// The caller interrupts the active turn before closing stdin on cancellation.
	cmd := exec.Command(executable, "app-server", "--listen", "stdio://")
	cmd.Dir = cwd
	c, err := startRPC(cmd, event, false)
	if err != nil {
		return nil, err
	}
	handshake, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := c.call(handshake, "initialize", map[string]any{"clientInfo": map[string]string{"name": "beeftv_local", "version": "1.0.0"}, "capabilities": map[string]bool{"experimentalApi": true}}, nil); err != nil {
		c.close()
		return nil, err
	}
	if err := c.write(map[string]any{"method": "initialized", "params": map[string]any{}}); err != nil {
		c.close()
		return nil, err
	}
	return c, nil
}
func startRPC(cmd *exec.Cmd, event func(wireMessage), jsonrpc bool) (*rpcClient, error) {
	mediatools.HideConsole(cmd)
	input, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		input.Close()
		return nil, err
	}
	cmd.Stderr = io.Discard // Never log provider credentials or raw model diagnostics.
	c := &rpcClient{cmd: cmd, input: input, pending: map[string]chan wireMessage{}, done: make(chan struct{}), event: event, jsonrpc: jsonrpc}
	cmd.WaitDelay = 3 * time.Second
	if err := cmd.Start(); err != nil {
		input.Close()
		return nil, err
	}
	go func() {
		scanner := bufio.NewScanner(output)
		scanner.Buffer(make([]byte, 64<<10), 16<<20)
		for scanner.Scan() {
			var m wireMessage
			if json.Unmarshal(scanner.Bytes(), &m) != nil {
				continue
			}
			if m.Method == "" {
				c.mu.Lock()
				ch := c.pending[string(m.ID)]
				c.mu.Unlock()
				if ch != nil {
					select {
					case ch <- m:
					default:
					}
				}
			} else if c.event != nil {
				c.event(m)
			}
		}
		_ = cmd.Wait()
		close(c.done)
	}()
	return c, nil
}
func (c *rpcClient) write(value any) error {
	if c.jsonrpc {
		if object, ok := value.(map[string]any); ok {
			object["jsonrpc"] = "2.0"
		}
	}
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_, err = c.input.Write(append(data, '\n'))
	return err
}
func (c *rpcClient) call(ctx context.Context, method string, params any, target any) error {
	id := fmt.Sprintf("beeftv-%d", c.seq.Add(1))
	raw, _ := json.Marshal(id)
	ch := make(chan wireMessage, 1)
	c.mu.Lock()
	c.pending[string(raw)] = ch
	c.mu.Unlock()
	defer func() { c.mu.Lock(); delete(c.pending, string(raw)); c.mu.Unlock() }()
	if err := c.write(map[string]any{"id": id, "method": method, "params": params}); err != nil {
		return err
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-c.done:
		return errors.New("Codex 进程已退出")
	case m := <-ch:
		if m.Error != nil {
			return fmt.Errorf("Codex %s 请求失败（%d）：%s", method, m.Error.Code, m.Error.Message)
		}
		if target != nil {
			return json.Unmarshal(m.Result, target)
		}
		return nil
	}
}
func (c *rpcClient) close() {
	_ = c.input.Close()
	select {
	case <-c.done:
	case <-time.After(2 * time.Second):
		_ = c.cmd.Process.Kill()
		<-c.done
	}
}
