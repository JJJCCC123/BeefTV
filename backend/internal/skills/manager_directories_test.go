package skills

import (
	"os"
	"path/filepath"
	"testing"
)

func TestManagerDirectoriesPreserveHierarchyAndDirectMembership(t *testing.T) {
	root := t.TempDir()
	writeLocalSkill(t, root, map[string]string{
		".skills-manager/skills/a.json":                `{"skill_id":"a","path":"one"}`,
		".skills-manager/scenarios/root.json":          `{"scenario_id":"root","name":"漫剧","sort_order":0}`,
		".skills-manager/scenarios/child.json":         `{"scenario_id":"child","name":"漫剧 / 分镜","sort_order":1}`,
		".skills-manager/scenario-skills/child/a.json": `{"skill_id":"a","sort_order":0}`,
	})
	dirs, err := readManagerDirectories(root, []ManagerSkill{{Slug: "one"}})
	if err != nil || len(dirs) != 2 {
		t.Fatalf("dirs: %+v %v", dirs, err)
	}
	if len(dirs[0].Slugs) != 0 || len(dirs[1].Path) != 2 || dirs[1].Path[1] != "分镜" || len(dirs[1].Slugs) != 1 || dirs[1].Slugs[0] != "one" {
		t.Fatalf("flattened or lost memberships: %+v", dirs)
	}
	data, err := os.ReadFile(filepath.Join(root, ".skills-manager/scenarios/child.json"))
	if err != nil || string(data) != `{"scenario_id":"child","name":"漫剧 / 分镜","sort_order":1}` {
		t.Fatal("source metadata changed")
	}
}
