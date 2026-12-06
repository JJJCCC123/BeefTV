package transcription

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSubtitleRunnerProcess(t *testing.T) {
	mode := os.Getenv("BEEFTV_SUBTITLE_RUNNER_TEST")
	if mode == "" {
		return
	}
	var request map[string]string
	if json.NewDecoder(os.Stdin).Decode(&request) != nil || request["audioPath"] != "authorized.wav" || request["language"] != "zh" {
		os.Exit(3)
	}
	switch mode {
	case "success":
		fmt.Print(`{"segments":[{"startMs":250,"endMs":1250,"text":"真实时码"}],"language":"zh"}`)
	case "invalid":
		fmt.Print(`{"segments":[{"startMs":-20,"endMs":1250,"text":"错误时码"}]}`)
	case "failure":
		fmt.Print(`{"error":"本地字幕模型不完整，请重新安装字幕组件"}`)
	case "cancel":
		time.Sleep(30 * time.Second)
	default:
		_, _ = io.WriteString(os.Stderr, "private diagnostic")
		os.Exit(2)
	}
	os.Exit(0)
}

func runnerFixture(t *testing.T, mode string) {
	t.Helper()
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	manifest := filepath.Join(t.TempDir(), "runtime.json")
	data, _ := json.Marshal(runtimeConfig{Executable: executable, Args: []string{"-test.run=^TestSubtitleRunnerProcess$"}})
	if err := os.WriteFile(manifest, data, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv(RuntimeEnv, manifest)
	t.Setenv("BEEFTV_SUBTITLE_RUNNER_TEST", mode)
}

func TestInstalledSubtitleRunnerUsesStructuredInputAndTimes(t *testing.T) {
	runnerFixture(t, "success")
	if !HasLocalRuntime() {
		t.Fatal("installed runner was not detected")
	}
	segments, language, err := NewClient("").Transcribe(context.Background(), "authorized.wav", "zh")
	if err != nil || language != "zh" || len(segments) != 1 || segments[0].StartMs != 250 || segments[0].EndMs != 1250 {
		t.Fatalf("segments=%+v language=%s err=%v", segments, language, err)
	}
}

func TestSubtitleRunnerRejectsBadTimesAndKeepsDiagnosticsPrivate(t *testing.T) {
	for _, mode := range []string{"invalid", "failure", "crash"} {
		t.Run(mode, func(t *testing.T) {
			runnerFixture(t, mode)
			_, _, err := NewClient("").Transcribe(context.Background(), "authorized.wav", "zh")
			if err == nil || strings.Contains(err.Error(), "private diagnostic") {
				t.Fatalf("error = %v", err)
			}
		})
	}
}

func TestSubtitleRunnerStopsWithTaskContext(t *testing.T) {
	runnerFixture(t, "cancel")
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	_, _, err := NewClient("").Transcribe(ctx, "authorized.wav", "zh")
	if err != context.DeadlineExceeded {
		t.Fatalf("error = %v", err)
	}
}
