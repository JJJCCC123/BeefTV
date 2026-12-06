package codexchat

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"infinite-canvas/backend/internal/agentconnect"
	"infinite-canvas/backend/internal/agentops"
	"strings"
	"testing"
	"time"
)

func TestSteerUsesActiveTurnAndNeverAppendsOutputToUser(t *testing.T) {
	s := fixture(t)
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "steer-ready"}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		v, _ := s.Session("owner", "canvas")
		if v.CanSteer && v.Messages[1].Text == "原回复" {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if _, err := s.Steer(context.Background(), "other", Request{Scope: "canvas", Text: "越权"}); err == nil {
		t.Fatal("cross-owner steer accepted")
	}
	if _, err := s.Steer(context.Background(), "owner", Request{Scope: "canvas", Text: "改成短篇"}); err != nil {
		t.Fatal(err)
	}
	v := settled(t, s)
	if v.Error != "" || len(v.Messages) != 4 || v.Messages[1].Text != "原回复" || v.Messages[2].Role != "user" || v.Messages[2].Text != "改成短篇" || v.Messages[3].Text != "收到补充：改成短篇" {
		t.Fatalf("messages corrupted: %+v", v)
	}
	if _, err := s.Steer(context.Background(), "owner", Request{Scope: "canvas", Text: "late"}); err == nil {
		t.Fatal("completed turn accepted steer")
	}
}

func TestImageOwnershipFullAccessAndHistoryTitle(t *testing.T) {
	s := fixture(t)
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	attachment, err := s.UploadImage("owner", "canvas", "screenshot.png", &data)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReadImage("other", "canvas", attachment.ID); err == nil {
		t.Fatal("cross-owner image")
	}
	if _, err := s.ReadImage("owner", "different", attachment.ID); err == nil {
		t.Fatal("cross-canvas image")
	}
	if _, err := s.ReadImage("owner", "canvas", "../test.png"); err == nil {
		t.Fatal("path traversal")
	}
	if _, err := s.UploadImage("owner", "canvas", "x.png", bytes.NewBufferString("not an image")); err == nil {
		t.Fatal("invalid image accepted")
	}
	for _, access := range []string{"full", "read-only"} {
		if _, err := s.Send("owner", Request{Scope: "canvas", Text: "inspect-settings", Access: access, Images: []string{attachment.ID}}); err != nil {
			t.Fatal(err)
		}
		v := settled(t, s)
		var payload struct {
			Sandbox, Approval, Name string
			Input                   []struct{ Type, Path string }
		}
		if err := json.Unmarshal([]byte(v.Messages[len(v.Messages)-1].Text), &payload); err != nil {
			t.Fatal(err)
		}
		wantSandbox, wantApproval := "read-only", "on-request"
		if access == "full" {
			wantSandbox, wantApproval = "danger-full-access", "never"
		}
		if payload.Sandbox != wantSandbox || payload.Approval != wantApproval || len(payload.Input) != 2 || payload.Input[1].Type != "localImage" || payload.Input[1].Path == "" {
			t.Fatalf("wrong runtime settings: %+v", payload)
		}
		if access == "full" && payload.Name != "BTV · 画布对话" {
			t.Fatal("missing history source title")
		}
		if v.Access != access || len(v.Messages[len(v.Messages)-2].Images) != 1 {
			t.Fatal("attachment/access not persisted")
		}
	}
}

func TestMCPConsentUsesSelectedAccessAndCorrectResponse(t *testing.T) {
	for _, tc := range []struct {
		access, text string
		accept       bool
	}{
		{"full", "mcp-consent", true},
		{"read-only", "mcp-consent", true},
		{"read-only", "mcp-consent", false},
		{"full", "mcp-consent-input", false},
	} {
		t.Run(tc.access+tc.text+fmt.Sprint(tc.accept), func(t *testing.T) {
			s := fixture(t)
			if _, err := s.Send("owner", Request{Scope: "canvas", Text: tc.text, Access: tc.access}); err != nil {
				t.Fatal(err)
			}
			if tc.access == "read-only" {
				deadline := time.Now().Add(5 * time.Second)
				id := ""
				for time.Now().Before(deadline) {
					v, _ := s.Session("owner", "canvas")
					if len(v.Approvals) > 0 {
						id = v.Approvals[0].ID
						break
					}
					time.Sleep(5 * time.Millisecond)
				}
				if id == "" {
					t.Fatal("MCP consent was silently rejected")
				}
				if err := s.Decide("other", "canvas", id, true); err == nil {
					t.Fatal("cross-owner consent")
				}
				if err := s.Decide("owner", "different", id, true); err == nil {
					t.Fatal("cross-scope consent")
				}
				if err := s.Decide("owner", "canvas", id, tc.accept); err != nil {
					t.Fatal(err)
				}
			}
			v := settled(t, s)
			var response struct {
				Result struct {
					Action        string
					Content, Meta any
				}
				Unsupported bool
			}
			if err := json.Unmarshal([]byte(v.Messages[1].Text), &response); err != nil {
				t.Fatal(err)
			}
			if tc.text == "mcp-consent-input" {
				if !response.Unsupported {
					t.Fatal("input form was auto-accepted")
				}
				return
			}
			want := "decline"
			if tc.accept {
				want = "accept"
			}
			if response.Unsupported || response.Result.Action != want || response.Result.Content != nil || response.Result.Meta != nil || len(v.Approvals) > 0 {
				t.Fatalf("wrong MCP response: %+v", response)
			}
		})
	}
}

func TestBothProvidersUsePerTurnCanvasAuthority(t *testing.T) {
	for _, provider := range []string{"codex", "workbuddy"} {
		t.Run(provider, func(t *testing.T) {
			s := fixture(t)
			if provider == "workbuddy" {
				s = workBuddyFixture(t)
			}
			dir := t.TempDir()
			clients := agentops.NewClientRegistry(dir)
			s.SetCanvasMCP(func(access, scope string) (agentconnect.LaunchSpec, func(), error) {
				return agentconnect.StartLocalChat(clients, dir, "/bundled/beeftv", provider, access, scope)
			})
			for _, access := range []string{"read-only", "full"} {
				if _, err := s.Send("owner", Request{Scope: "canvas", Text: "inspect-settings", Access: access}); err != nil {
					t.Fatal(err)
				}
				v := settled(t, s)
				if v.Error != "" {
					t.Fatal(v.Error)
				}
				var p struct{ Canvas json.RawMessage }
				if err := json.Unmarshal([]byte(v.Messages[len(v.Messages)-1].Text), &p); err != nil {
					t.Fatal(err)
				}
				var spec struct {
					Command string
					Args    []string
				}
				data := p.Canvas
				if provider == "workbuddy" {
					var list []json.RawMessage
					_ = json.Unmarshal(data, &list)
					if len(list) != 1 {
						t.Fatal("missing ACP canvas server")
					}
					data = list[0]
				}
				if err := json.Unmarshal(data, &spec); err != nil {
					t.Fatal(err)
				}
				if spec.Command != "/bundled/beeftv" || strings.Contains(strings.Join(spec.Args, " "), "--read-only") != (access == "read-only") {
					t.Fatal("wrong provider canvas launch")
				}
				if provider == "codex" && !strings.Contains(strings.Join(spec.Args, " "), "--canvas-scope canvas") {
					t.Fatal("missing canvas checkpoint scope")
				}
				live, err := clients.ListLive()
				if err != nil || len(live) != 0 {
					t.Fatal("per-turn credential not revoked", err)
				}
			}
		})
	}
}
