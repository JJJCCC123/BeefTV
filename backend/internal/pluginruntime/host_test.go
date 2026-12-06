package pluginruntime

import (
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

type ownedDocuments struct{}

func (ownedDocuments) UserCanvasProject(user, canvas string) (json.RawMessage, error) {
	if user != "owner" || (canvas != "one" && canvas != "two") {
		return nil, errors.New("not owned")
	}
	return json.RawMessage(`{"nodes":[],"connections":[]}`), nil
}

type testSkills struct{ root string }

func (s testSkills) ManagerSkillPath(_, slug string) (string, error) {
	return filepath.Join(s.root, slug, "SKILL.md"), nil
}

func testHost(t *testing.T) *Host {
	t.Helper()
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node unavailable")
	}
	root := t.TempDir()
	entry := filepath.Join(root, "runner.mjs")
	source := `import {createInterface} from 'node:readline';
const lines=createInterface({input:process.stdin});let started=false;
lines.on('line',line=>{const value=JSON.parse(line);
if(value.stop){process.exit(0);return;}
if(!started){started=true;
if(value.request.value==='hold'){setInterval(()=>{},1000);return;}
if(value.request.action==='h3-options'){process.stdout.write(JSON.stringify({result:{workflows:[{name:'test'}]}}));process.exit(0);}
if(value.request.action==='video-options'){process.stdout.write(JSON.stringify({result:{models:[{key:'channel::video',mode:'api'}]}}));process.exit(0);}
if(value.request.action==='configure'){
if(value.request.kind==='directory'&&value.request.value==='invalid'){process.stderr.write('raw sdk credential=do-not-expose');process.stdout.write(JSON.stringify({failure:{code:'directory-access',message:'文件夹不存在，请重新选择目录。'}}));process.exit(1);}
process.stdout.write(JSON.stringify({result:{nodeId:'new-reference'}}));process.exit(0);}
setInterval(()=>{},1000);}});`
	if err = os.WriteFile(entry, []byte(source), 0600); err != nil {
		t.Fatal(err)
	}
	h := New(ownedDocuments{}, testSkills{root}, root, node, entry)
	t.Cleanup(h.Close)
	return h
}
func waitDone(t *testing.T, execution *Execution) {
	t.Helper()
	select {
	case <-execution.Done():
	case <-time.After(10 * time.Second):
		t.Fatal("runner did not exit")
	}
}

func TestOwnershipAndIndependentCanvasProcesses(t *testing.T) {
	h := testHost(t)
	if _, err := h.Start("other", Request{Action: "run", CanvasID: "one", OperationID: "a"}); err == nil {
		t.Fatal("cross-owner start allowed")
	}
	if _, err := h.Status("other", "one"); err == nil {
		t.Fatal("cross-owner status allowed")
	}
	if err := h.Stop("other", "one"); err == nil {
		t.Fatal("cross-owner stop allowed")
	}
	one, err := h.Start("owner", Request{Action: "run", CanvasID: "one", OperationID: "a"})
	if err != nil {
		t.Fatal(err)
	}
	replay, err := h.Start("owner", Request{Action: "run", CanvasID: "one", OperationID: "a"})
	if err != nil || replay != one {
		t.Fatal("same operation was not replayed")
	}
	if _, err = h.Start("owner", Request{Action: "run", CanvasID: "one", OperationID: "different"}); err == nil {
		t.Fatal("duplicate canvas process allowed")
	}
	two, err := h.Start("owner", Request{Action: "run", CanvasID: "two", OperationID: "b"})
	if err != nil {
		t.Fatal(err)
	}
	if len(h.Active("owner")) != 2 || len(h.Active("other")) != 0 {
		t.Fatal("incorrect active process scope")
	}
	if err = h.Stop("owner", "one"); err != nil {
		t.Fatal(err)
	}
	waitDone(t, one)
	status, err := h.Status("owner", "two")
	if err != nil || !status.Running {
		t.Fatal("stopping one canvas interrupted another")
	}
	h.Close()
	waitDone(t, two)
	if _, err = h.Start("owner", Request{Action: "run", CanvasID: "one", OperationID: "after-close"}); err == nil {
		t.Fatal("closed runtime restarted")
	}
}

func TestReadOnlyOptionResultAndFailedStartCleanup(t *testing.T) {
	h := testHost(t)
	done, err := h.Start("owner", Request{Action: "h3-options", CanvasID: "one", OperationID: "options"})
	if err != nil {
		t.Fatal(err)
	}
	waitDone(t, done)
	status := done.Status()
	if status.Running || status.Error != "" {
		t.Fatalf("unexpected status %+v", status)
	}
	var result struct{ Workflows []struct{ Name string } }
	if json.Unmarshal(status.Result, &result) != nil || len(result.Workflows) != 1 || result.Workflows[0].Name != "test" {
		t.Fatal("missing option result")
	}
	h.node = filepath.Join(t.TempDir(), "missing-node")
	if _, err = h.Start("owner", Request{Action: "run", CanvasID: "two", OperationID: "missing"}); err == nil {
		t.Fatal("invalid interpreter accepted")
	}
	status, err = h.Status("owner", "two")
	if err != nil || status.Running || status.Error == "" {
		t.Fatal("failed start was not finalized")
	}
	h.Close()
}

func TestConfigurationReceiptsAndPublicFailureDoNotExposeChildStderr(t *testing.T) {
	h := testHost(t)
	done, err := h.Start("owner", Request{Action: "configure", Kind: "add-reference", CanvasID: "one", OperationID: "add"})
	if err != nil {
		t.Fatal(err)
	}
	waitDone(t, done)
	status, err := h.Status("owner", "one")
	if err != nil || string(status.Result) != `{"nodeId":"new-reference"}` || status.Error != "" {
		t.Fatalf("missing reference receipt: %+v %v", status, err)
	}
	done, err = h.Start("owner", Request{Action: "configure", Kind: "directory", Value: json.RawMessage(`"invalid"`), CanvasID: "one", OperationID: "invalid"})
	if err != nil {
		t.Fatal(err)
	}
	waitDone(t, done)
	status, err = h.Status("owner", "one")
	if err != nil || status.Running || status.Error != "文件夹不存在，请重新选择目录。" || len(status.Result) != 0 {
		t.Fatalf("incorrect public failure: %+v %v", status, err)
	}
}

func TestVideoOptionsReturnsPublicResultWithoutStartingGeneration(t *testing.T) {
	h := testHost(t)
	done, err := h.Start("owner", Request{Action: "video-options", CanvasID: "one", OperationID: "options"})
	if err != nil {
		t.Fatal(err)
	}
	waitDone(t, done)
	status := done.Status()
	if status.Running || status.Error != "" || string(status.Result) != `{"models":[{"key":"channel::video","mode":"api"}]}` {
		t.Fatalf("incorrect video options: %+v", status)
	}
	if len(h.Active("owner")) != 0 {
		t.Fatal("option read left a workflow running")
	}
}

func TestVideoSettingsDoNotReplaceOrInterruptRunningCanvas(t *testing.T) {
	h := testHost(t)
	run, err := h.Start("owner", Request{Action: "run", CanvasID: "one", OperationID: "run"})
	if err != nil {
		t.Fatal(err)
	}
	for _, request := range []Request{
		{Action: "video-options", CanvasID: "one", OperationID: "read"},
		{Action: "configure", Kind: "video", CanvasID: "one", OperationID: "local", Value: json.RawMessage(`{"model":"local::h3"}`)},
	} {
		execution, err := h.Start("owner", request)
		if err != nil {
			t.Fatal(err)
		}
		waitDone(t, execution)
		if result := execution.Status(); result.Error != "" || len(result.Result) == 0 {
			t.Fatalf("missing settings result: %+v", result)
		}
		status, err := h.Status("owner", "one")
		if err != nil || !status.Running || len(status.Result) != 0 {
			t.Fatalf("settings replaced runner status: %+v %v", status, err)
		}
		if active := h.Active("owner"); len(active) != 1 || active[0] != "one" {
			t.Fatalf("settings leaked into active canvases: %v", active)
		}
	}
	if _, err := h.Start("owner", Request{Action: "configure", Kind: "directory", CanvasID: "one", OperationID: "unsafe"}); err == nil {
		t.Fatal("directory edit interrupted active workflow")
	}
	if _, err := h.Start("other", Request{Action: "video-options", CanvasID: "one", OperationID: "other"}); err == nil {
		t.Fatal("cross-owner options allowed")
	}
	if err := h.Stop("owner", "one"); err != nil {
		t.Fatal(err)
	}
	waitDone(t, run)
}

func TestSlowClientOptionsDoNotBlockOtherRoutesOrVideoExecution(t *testing.T) {
	h := testHost(t)
	client, err := h.Start("owner", Request{Action: "h3-options", CanvasID: "one", OperationID: "slow-client", Value: json.RawMessage(`"hold"`)})
	if err != nil {
		t.Fatal(err)
	}
	native, err := h.Start("owner", Request{Action: "video-options", CanvasID: "one", OperationID: "native"})
	if err != nil {
		t.Fatal("client option read blocked native routes:", err)
	}
	waitDone(t, native)
	if native.Status().Error != "" || len(native.Status().Result) == 0 {
		t.Fatal("native options were not returned")
	}
	refreshed, err := h.Start("owner", Request{Action: "video-options", CanvasID: "one", OperationID: "refresh"})
	if err != nil || refreshed == native {
		t.Fatal("finished option read was cached instead of refreshed")
	}
	waitDone(t, refreshed)
	replay, err := h.Start("owner", Request{Action: "h3-options", CanvasID: "one", OperationID: "read-again", Value: json.RawMessage(`"hold"`)})
	if err != nil || replay != client {
		t.Fatal("identical in-flight option read was not shared")
	}
	setting, err := h.Start("owner", Request{Action: "configure", Kind: "video", CanvasID: "one", OperationID: "local", Value: json.RawMessage(`{"model":"local::h3"}`)})
	if err != nil {
		t.Fatal("option read blocked saving the local route:", err)
	}
	waitDone(t, setting)
	run, err := h.Start("owner", Request{Action: "run", CanvasID: "one", OperationID: "run"})
	if err != nil {
		t.Fatal("option read blocked video execution:", err)
	}
	if active := h.Active("owner"); len(active) != 1 || active[0] != "one" {
		t.Fatalf("option read leaked into workflow state: %v", active)
	}
	if err = h.Stop("owner", "one"); err != nil {
		t.Fatal(err)
	}
	waitDone(t, run)
	if !client.Status().Running {
		t.Fatal("stopping generation interrupted the independent option read")
	}
}
