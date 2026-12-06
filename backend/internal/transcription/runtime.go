package transcription

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"infinite-canvas/backend/internal/mediatools"
)

const RuntimeEnv = "CANVAS_TRANSCRIPTION_RUNTIME"

type runtimeConfig struct {
	Executable string   `json:"executable"`
	Args       []string `json:"args"`
}

func runtimeManifest() string {
	if path := strings.TrimSpace(os.Getenv(RuntimeEnv)); path != "" {
		return path
	}
	executable, _ := os.Executable()
	for _, root := range []string{filepath.Dir(executable), filepath.Join(filepath.Dir(executable), "..", "Resources")} {
		path := filepath.Join(root, "agent-host", "transcription-runtime", "runtime.json")
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
			return path
		}
	}
	return ""
}

// HasLocalRuntime reports an installed plugin runner, without starting a model.
func HasLocalRuntime() bool { return runtimeManifest() != "" }

func transcribeRuntime(ctx context.Context, audioPath, language string) ([]Segment, string, error) {
	manifest := runtimeManifest()
	if manifest == "" {
		return nil, "", fmt.Errorf("未安装本地字幕运行环境，请安装字幕组件；也可设置 %s 使用转写服务", BaseURLEnv)
	}
	data, err := os.ReadFile(manifest)
	var config runtimeConfig
	if err != nil || json.Unmarshal(data, &config) != nil || strings.TrimSpace(config.Executable) == "" {
		return nil, "", fmt.Errorf("本地字幕运行环境配置无效，请重新安装字幕组件")
	}
	root, err := filepath.Abs(filepath.Dir(manifest))
	if err != nil {
		return nil, "", fmt.Errorf("无法打开本地字幕运行环境")
	}
	program := config.Executable
	if !filepath.IsAbs(program) {
		program = filepath.Join(root, program)
	}
	request, err := json.Marshal(map[string]string{"audioPath": audioPath, "language": language})
	if err != nil {
		return nil, "", err
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, program, config.Args...)
	mediatools.HideConsole(cmd)
	cmd.Dir, cmd.Stdin = root, bytes.NewReader(request)
	var output bytes.Buffer
	cmd.Stdout = &output
	// Model diagnostics may contain machine paths. Only the runner's structured
	// public result is exposed to tasks; subprocess stderr is never persisted.
	err = cmd.Run()
	if ctx.Err() != nil {
		return nil, "", ctx.Err()
	}
	var reply struct {
		Segments []Segment `json:"segments"`
		Language string    `json:"language"`
		Error    string    `json:"error"`
	}
	if json.Unmarshal(output.Bytes(), &reply) != nil {
		return nil, "", fmt.Errorf("本地字幕运行器未返回有效结果，请检查字幕组件是否完整")
	}
	if reply.Error != "" {
		return nil, "", fmt.Errorf("%s", reply.Error)
	}
	if err != nil {
		return nil, "", fmt.Errorf("本地字幕识别失败，请重新识别")
	}
	previousEnd := int64(0)
	for _, segment := range reply.Segments {
		if segment.StartMs < previousEnd || segment.EndMs <= segment.StartMs || segment.EndMs > math.MaxInt32 || strings.TrimSpace(segment.Text) == "" {
			return nil, "", fmt.Errorf("本地识别返回了无效的字幕时间，当前字幕已保留")
		}
		previousEnd = segment.EndMs
	}
	if len(reply.Segments) == 0 {
		return nil, "", fmt.Errorf("本地识别未发现清晰语音，请检查视频原声")
	}
	return reply.Segments, reply.Language, nil
}
