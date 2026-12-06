package skills

import (
	"os"
	"path/filepath"
	"testing"
)

func TestInstalledSkillDirectoryFilteringBeforePagination(t *testing.T) {
	s, _ := agentSkillFixture(t)
	root := t.TempDir()
	for _, slug := range []string{"one", "two", "orphan"} {
		writeLocalSkill(t, filepath.Join(root, slug), map[string]string{
			"SKILL.md": "---\nname: " + slug + "\ndescription: 镜头创作\n---\n规则",
		})
	}
	writeLocalSkill(t, root, map[string]string{
		".skills-manager/skills/a.json":                `{"skill_id":"a","path":"one"}`,
		".skills-manager/skills/b.json":                `{"skill_id":"b","path":"two"}`,
		".skills-manager/scenarios/root.json":          `{"scenario_id":"root","name":"漫剧"}`,
		".skills-manager/scenarios/shots.json":         `{"scenario_id":"shots","name":"漫剧 / 分镜"}`,
		".skills-manager/scenarios/empty.json":         `{"scenario_id":"empty","name":"空目录"}`,
		".skills-manager/scenario-skills/shots/a.json": `{"skill_id":"a"}`,
		".skills-manager/scenario-skills/shots/b.json": `{"skill_id":"b"}`,
		".skills-manager/scenario-skills/root/a.json":  `{"skill_id":"a"}`,
	})
	if _, err := s.ConnectManager("owner", root); err != nil {
		t.Fatal(err)
	}
	for _, slug := range []string{"one", "two", "orphan"} {
		if _, err := s.ImportManagerSkill("owner", slug); err != nil {
			t.Fatal(err)
		}
	}
	local := installAgentSkill(t, s, map[string]string{"SKILL.md": "---\nname: local\ndescription: 私人技能\n---\n规则"})
	for _, directory := range []string{"root", "shots"} {
		for page := 1; page <= 2; page++ {
			list, err := s.Skills("owner", SkillListRequest{Scope: "mine", Directory: directory, Page: page, PageSize: 1})
			if err != nil || list.TotalCount != 2 || len(list.Skills) != 1 || list.HasMore != (page == 1) {
				t.Fatalf("directory=%s page=%d list=%+v err=%v", directory, page, list, err)
			}
		}
	}
	list, err := s.Skills("owner", SkillListRequest{Scope: "mine", Directory: "root", Search: "two"})
	if err != nil || list.TotalCount != 1 || list.Skills[0].SkillName != "two" {
		t.Fatalf("search not filtered before counting: %+v %v", list, err)
	}
	list, err = s.Skills("owner", SkillListRequest{Scope: "mine", Directory: "empty"})
	if err != nil || list.TotalCount != 0 || len(list.Skills) != 0 {
		t.Fatalf("empty directory broadened query: %+v %v", list, err)
	}
	list, err = s.Skills("owner", SkillListRequest{Scope: "mine", Directory: "unclassified"})
	if err != nil || list.TotalCount != 2 {
		t.Fatalf("unclassified skills lost: %+v %v", list, err)
	}
	for _, item := range list.Skills {
		if item.SkillName != "orphan" && item.SkillID != local.SkillID {
			t.Fatalf("classified skill appeared as unclassified: %+v", item)
		}
	}
	if _, err := s.Skills("owner", SkillListRequest{Scope: "mine", Directory: "missing"}); err == nil {
		t.Fatal("unknown directory silently listed all skills")
	}
	if _, err := s.Skills("owner", SkillListRequest{Scope: "public", Directory: "root"}); err == nil {
		t.Fatal("directory filter accepted outside installed scope")
	}
	if _, err := s.ConnectManager("another", root); err != nil {
		t.Fatal(err)
	}
	list, err = s.Skills("another", SkillListRequest{Scope: "mine", Directory: "root"})
	if err != nil || list.TotalCount != 0 {
		t.Fatalf("private skill membership leaked: %+v %v", list, err)
	}
	if err := os.RemoveAll(root); err != nil {
		t.Fatal(err)
	}
	list, err = s.Skills("owner", SkillListRequest{Scope: "mine"})
	if err != nil || list.TotalCount != 4 {
		t.Fatalf("missing central directory prevented opening installed skills: %+v %v", list, err)
	}
	if _, err := s.Skills("owner", SkillListRequest{Scope: "mine", Directory: "root"}); err == nil {
		t.Fatal("missing central directory broadened the selected filter")
	}
}
