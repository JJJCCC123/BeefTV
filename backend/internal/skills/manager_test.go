package skills

import (
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func TestConcurrentManagerSyncKeepsOneInstalledVersion(t *testing.T) {
	s, _ := agentSkillFixture(t)
	root := t.TempDir()
	writeLocalSkill(t, filepath.Join(root, "director"), map[string]string{"SKILL.md": "---\nname: director\ndescription: 镜头创作\n---\n原始规则"})
	if _, err := s.ConnectManager("owner", root); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	results := make(chan *SkillItem, 8)
	failures := make(chan error, 8)
	for range 8 {
		wg.Go(func() {
			item, err := s.WithRepo(s.repo).ImportManagerSkill("owner", "director")
			if err != nil {
				failures <- err
				return
			}
			results <- item
		})
	}
	wg.Wait()
	close(results)
	close(failures)
	for err := range failures {
		t.Fatal(err)
	}
	version := ""
	count := 0
	for item := range results {
		if version != "" && item.VersionID != version {
			t.Fatal("concurrent sync created duplicate versions")
		}
		version = item.VersionID
		count++
	}
	if count != 8 {
		t.Fatalf("only %d syncs succeeded", count)
	}
	versions, err := s.repo.SkillVersions(managerIdentity("owner", root, "director"))
	if err != nil || len(versions) != 1 {
		t.Fatalf("versions = %d, error = %v", len(versions), err)
	}
}

func TestManagerSelectionPreservesFilesVersionsAndDisabledState(t *testing.T) {
	s, _ := agentSkillFixture(t)
	root := t.TempDir()
	text := "---\nname: director\ndescription: 镜头创作\n---\n原始规则\n"
	writeLocalSkill(t, filepath.Join(root, "director"), map[string]string{"SKILL.md": text, "references/镜头.md": "原始资料", "scripts/check.py": "print('ok')\n"})
	writeLocalSkill(t, filepath.Join(root, "unused"), map[string]string{"SKILL.md": text})
	catalog, err := s.ConnectManager("owner", root)
	if err != nil || len(catalog.Skills) != 2 {
		t.Fatalf("catalog: %+v %v", catalog, err)
	}
	items, _ := s.AddedSkills("owner")
	if len(items) != 0 {
		t.Fatal("listing installed unselected skills")
	}
	item, err := s.ImportManagerSkill("owner", "director")
	if err != nil {
		t.Fatal(err)
	}
	if item.SourceType != "manager" || item.FileCount != 3 || !item.IsPrivate || !item.IsAdded {
		t.Fatalf("import: %+v", item)
	}
	old := Pin{SkillID: item.SkillID, VersionID: item.VersionID, ContentHash: item.ContentHash}
	if err := s.EnsureSkillPackages(); err != nil {
		t.Fatal(err)
	}
	unchanged, _ := s.SkillDetail("owner", item.SkillID)
	if unchanged.VersionID != old.VersionID || unchanged.FileCount != 3 {
		t.Fatal("restart replaced package")
	}
	if _, err := s.SetSkillAdded("owner", item.SkillID, false); err != nil {
		t.Fatal(err)
	}
	writeLocalSkill(t, filepath.Join(root, "director"), map[string]string{"references/镜头.md": "更新资料"})
	next, err := s.SyncGitHubSkill("owner", item.SkillID)
	if err != nil || next.VersionID == old.VersionID || next.IsAdded {
		t.Fatalf("sync: %+v %v", next, err)
	}
	if _, err := s.SetSkillAdded("owner", item.SkillID, true); err != nil {
		t.Fatal(err)
	}
	resource, err := s.AgentFile("owner", old, "references/镜头.md", SkillReadOptions{})
	if err != nil || resource.Content != "原始资料" {
		t.Fatalf("old pin changed: %+v %v", resource, err)
	}
	data, _ := os.ReadFile(filepath.Join(root, "director", "SKILL.md"))
	if string(data) != text {
		t.Fatal("central skill was modified")
	}
	if _, err := s.ImportManagerSkill("owner", "../unused"); err == nil {
		t.Fatal("path traversal accepted")
	}
	if _, err := s.SkillDetail("another", item.SkillID); err == nil {
		t.Fatal("private skill leaked")
	}
}

func TestManagerMissingSourceKeepsInstalledPackage(t *testing.T) {
	s, _ := agentSkillFixture(t)
	root := t.TempDir()
	writeLocalSkill(t, filepath.Join(root, "director"), map[string]string{"SKILL.md": "---\nname: director\ndescription: original\n---\nBody"})
	if _, err := s.ConnectManager("owner", root); err != nil {
		t.Fatal(err)
	}
	item, err := s.ImportManagerSkill("owner", "director")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(filepath.Join(root, "director")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SyncManagerSkill("owner", item.SkillID); err == nil {
		t.Fatal("missing source reported success")
	}
	if _, err := s.AgentVersion("owner", Pin{SkillID: item.SkillID, VersionID: item.VersionID, ContentHash: item.ContentHash}); err != nil {
		t.Fatal("source loss removed pinned cache", err)
	}
}
