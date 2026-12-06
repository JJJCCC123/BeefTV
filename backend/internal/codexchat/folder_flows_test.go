package codexchat

import (
	"encoding/json"
	"infinite-canvas/backend/internal/folderflow"
	"testing"
)

func TestFolderFlowDriverUsesOriginalThreadSettingsAndDispatchIdentity(t *testing.T) {
	s := controlFixture(t)
	if _, err := s.Send("owner", Request{Scope: "canvas", Text: "hello", Model: "chosen-model", ReasoningEffort: "xhigh", Access: "full", Skills: []string{"director"}}); err != nil {
		t.Fatal(err)
	}
	original := settled(t, s)
	driver := folderFlowDriver{service: s}
	item := folderflow.Item{ID: "source", CanvasID: "canvas", ConversationID: original.ConversationID, DispatchID: "flow/one/source/1"}
	if err := driver.Send("owner", folderflow.Folder{CanvasID: "canvas"}, item, "inspect-settings"); err != nil {
		t.Fatal(err)
	}
	result := settled(t, s)
	var output struct{ Model, Effort, ThreadMethod, ResumedThread string }
	if err := json.Unmarshal([]byte(result.Messages[3].Text), &output); err != nil {
		t.Fatal(err)
	}
	if output.Model != "chosen-model" || output.Effort != "xhigh" || output.ThreadMethod != "thread/resume" || output.ResumedThread != original.ThreadID {
		t.Fatal("lost actual thread configuration", output)
	}
	state, err := driver.State("owner", "canvas", original.ConversationID, item.DispatchID)
	if err != nil || !state.HasDispatch || state.Busy {
		t.Fatal("original dispatch cannot be reconciled", state, err)
	}
	item.ConversationID = "a-different-chat"
	if err := driver.Send("owner", folderflow.Folder{CanvasID: "canvas"}, item, "do not send"); err == nil {
		t.Fatal("late response retargeted to a new conversation")
	}
}
