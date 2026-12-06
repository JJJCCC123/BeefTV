package skills

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"gorm.io/gorm"
)

func syncManagerOK(t *testing.T, s *Service, owner string) ManagerSyncStatus {
	t.Helper()
	status, err := s.SyncManager(context.Background(), owner)
	if err != nil || len(status.Errors) > 0 || status.Running || status.LastSyncedAt == nil {
		t.Fatalf("sync failed: %+v %v", status, err)
	}
	return status
}

func TestManagerMirrorFollowsChangesDeletionAndRestoration(t *testing.T) {
	s, _ := agentSkillFixture(t)
	root := t.TempDir()
	dir := filepath.Join(root, "director")
	files := map[string]string{"SKILL.md": "---\nname: director\ndescription: Original rules\n---\nBody", "references/shot.md": "original reference", "scripts/check.py": "print('ok')\n"}
	writeLocalSkill(t, dir, files)
	catalog, err := s.ConnectManager("owner", root)
	if err != nil {
		t.Fatal(err)
	}
	root = catalog.Root
	if status := syncManagerOK(t, s, "owner"); status.Updated != 1 || status.Completed != 1 {
		t.Fatalf("first sync: %+v", status)
	}
	id := managerIdentity("owner", root, "director")
	first, err := s.SkillDetail("owner", id)
	if err != nil || first.FileCount != 3 || !first.IsAdded {
		t.Fatalf("installed: %+v %v", first, err)
	}
	if status := syncManagerOK(t, s, "owner"); status.Updated != 0 {
		t.Fatalf("unchanged: %+v", status)
	}
	versions, err := s.repo.SkillVersions(id)
	if err != nil || len(versions) != 1 {
		t.Fatalf("duplicate versions: %+v %v", versions, err)
	}
	if _, err := s.SetSkillAdded("owner", id, false); err != nil {
		t.Fatal(err)
	}
	files["references/shot.md"] = "updated reference"
	writeLocalSkill(t, dir, files)
	writeLocalSkill(t, filepath.Join(root, "new-skill"), map[string]string{"SKILL.md": "# New skill\n\nAdditional rules"})
	if status := syncManagerOK(t, s, "owner"); status.Updated != 2 {
		t.Fatalf("new and changed: %+v", status)
	}
	changed, err := s.SkillDetail("owner", id)
	if err != nil || changed.VersionID == first.VersionID || changed.IsAdded {
		t.Fatalf("changed: %+v %v", changed, err)
	}
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	if status := syncManagerOK(t, s, "owner"); status.Removed != 1 {
		t.Fatalf("removed: %+v", status)
	}
	if _, err := s.repo.Skill(id); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("removed skill remains active: %v", err)
	}
	items, err := s.AddedSkills("owner")
	if err != nil || len(items) != 1 {
		t.Fatalf("current list after deletion: %+v %v", items, err)
	}
	versions, err = s.repo.SkillVersions(id)
	if err != nil || len(versions) != 2 {
		t.Fatalf("lost versions: %+v %v", versions, err)
	}
	for _, version := range versions {
		if _, err := os.Stat(filepath.Join(s.dataDir, "skill-packages", filepath.FromSlash(version.PackageKey))); err != nil {
			t.Fatal("historical package lost", err)
		}
	}
	writeLocalSkill(t, dir, files)
	if status := syncManagerOK(t, s, "owner"); status.Updated != 1 {
		t.Fatalf("restored: %+v", status)
	}
	restored, err := s.SkillDetail("owner", id)
	if err != nil || restored.VersionID != changed.VersionID || restored.IsAdded {
		t.Fatalf("restore changed version or enabled state: %+v %v", restored, err)
	}
	versions, err = s.repo.SkillVersions(id)
	if err != nil || len(versions) != 2 {
		t.Fatalf("restore duplicated versions: %+v %v", versions, err)
	}
	for path, want := range files {
		data, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(path)))
		if err != nil || string(data) != want {
			t.Fatalf("source modified: %s %v", path, err)
		}
	}
}

func TestManagerMirrorProtectsOfflineIncompleteAndUnrelatedSources(t *testing.T) {
	s, _ := agentSkillFixture(t)
	root := t.TempDir()
	dir := filepath.Join(root, "director")
	writeLocalSkill(t, dir, map[string]string{"SKILL.md": "# Director\n\nRules"})
	if _, err := s.ConnectManager("owner", root); err != nil {
		t.Fatal(err)
	}
	syncManagerOK(t, s, "owner")
	catalog, err := s.ManagerCatalog("owner")
	if err != nil {
		t.Fatal(err)
	}
	id := managerIdentity("owner", catalog.Root, "director")
	if _, err := s.ConnectManager("another", root); err != nil {
		t.Fatal(err)
	}
	syncManagerOK(t, s, "another")
	otherID := managerIdentity("another", catalog.Root, "director")
	private := installAgentSkill(t, s, map[string]string{"SKILL.md": "# Private\n\nUser maintained"})
	if err := os.Remove(filepath.Join(dir, "SKILL.md")); err != nil {
		t.Fatal(err)
	}
	if status := syncManagerOK(t, s, "owner"); status.Removed != 0 {
		t.Fatalf("incomplete directory removed: %+v", status)
	}
	if _, err := s.repo.Skill(id); err != nil {
		t.Fatal("incomplete source lost", err)
	}
	offline := root + "-offline"
	if err := os.Rename(root, offline); err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(offline)
	if status, err := s.SyncManager(context.Background(), "owner"); err == nil || status.Error == "" {
		t.Fatalf("offline source reported success: %+v %v", status, err)
	}
	if _, err := s.repo.Skill(id); err != nil {
		t.Fatal("offline source removed installed skill", err)
	}
	if err := os.Rename(offline, root); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := s.SyncManager(ctx, "owner"); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel ignored: %v", err)
	}
	if _, err := s.repo.Skill(id); err != nil {
		t.Fatal("canceled pass removed skill", err)
	}
	if status := syncManagerOK(t, s, "owner"); status.Removed != 1 {
		t.Fatalf("delete: %+v", status)
	}
	for _, unrelated := range []string{otherID, private.SkillID} {
		if _, err := s.repo.Skill(unrelated); err != nil {
			t.Fatal("unrelated source removed", err)
		}
	}
	otherRoot := t.TempDir()
	if _, err := s.ConnectManager("owner", otherRoot); err != nil {
		t.Fatal(err)
	}
	writeLocalSkill(t, filepath.Join(root, "director"), map[string]string{"SKILL.md": "# Restored\n\nRules"})
	if _, err := s.ConnectManager("owner", root); err != nil {
		t.Fatal(err)
	}
	syncManagerOK(t, s, "owner")
	if _, err := s.ConnectManager("owner", otherRoot); err != nil {
		t.Fatal(err)
	}
	if status := syncManagerOK(t, s, "owner"); status.Removed != 0 {
		t.Fatalf("other root retired source: %+v", status)
	}
	if _, err := s.repo.Skill(id); err != nil {
		t.Fatal("disconnected source removed", err)
	}
}

func TestManagerMirrorWorkerStartsOnceAndStopsWithService(t *testing.T) {
	s, _ := agentSkillFixture(t)
	root := t.TempDir()
	writeLocalSkill(t, filepath.Join(root, "director"), map[string]string{"SKILL.md": "# Director\n\nRules"})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	started := 0
	s.runWorkerLoop = func(run func(context.Context)) bool {
		started++
		go func() { defer close(done); run(ctx) }()
		return true
	}
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("worker did not stop")
		}
	})
	s.StartManagerSync("owner")
	deadline := time.Now().Add(5 * time.Second)
	for s.managerSyncStatus("owner").LastSyncedAt == nil && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if s.managerSyncStatus("owner").LastSyncedAt == nil {
		t.Fatal("worker did not start")
	}
	if _, err := s.ConnectManager("owner", root); err != nil {
		t.Fatal(err)
	}
	s.WithRepo(s.repo).StartManagerSync("owner")
	if started != 1 {
		t.Fatalf("started %d duplicate workers", started)
	}
	deadline = time.Now().Add(5 * time.Second)
	for s.managerSyncStatus("owner").Completed != 1 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if s.managerSyncStatus("owner").Completed != 1 {
		t.Fatal("connecting an existing worker did not trigger immediate sync")
	}
	items, err := s.AddedSkills("owner")
	if err != nil || len(items) != 1 {
		t.Fatalf("worker did not install: %+v %v", items, err)
	}
}
