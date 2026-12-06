package skills

import (
	"strings"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/repository"
)

// Directory membership comes from Manager's exported metadata; SQL still owns
// visibility, search, totals and pagination of the installed skill list.
func (s *Service) filterSkillDirectory(userID, directoryID string, filter *repository.SkillListFilter) error {
	directoryID = strings.TrimSpace(directoryID)
	if directoryID == "" {
		return nil
	}
	if filter.Scope != "mine" {
		return kernel.BadAuthRequest("分类目录仅用于我的技能")
	}
	root, err := s.managerRoot(userID)
	if err != nil {
		return err
	}
	if root == "" {
		if directoryID == "unclassified" {
			return nil
		}
		return kernel.BadAuthRequest("技能分类不存在，请刷新分类目录")
	}
	root, err = managerDirectory(root)
	if err != nil {
		return err
	}
	rows, err := s.repo.ManagerSkills(userID)
	if err != nil {
		return err
	}
	available := []ManagerSkill{}
	ids := map[string]string{}
	for _, row := range rows {
		if row.Status == skillStatusEnabled && managerIdentity(userID, root, row.SourceSubdir) == row.ID {
			available = append(available, ManagerSkill{Slug: row.SourceSubdir})
			ids[row.SourceSubdir] = row.ID
		}
	}
	directories, err := readManagerDirectories(root, available)
	if err != nil {
		return err
	}
	var selected []string
	if directoryID != "unclassified" {
		for _, directory := range directories {
			if directory.ID == directoryID {
				selected = directory.Path
				break
			}
		}
		if len(selected) == 0 {
			return kernel.BadAuthRequest("技能分类不存在，请刷新分类目录")
		}
	}
	matched := []string{}
	seen := map[string]bool{}
	for _, directory := range directories {
		if len(directory.Path) < len(selected) {
			continue
		}
		matches := true
		for i, part := range selected {
			if directory.Path[i] != part {
				matches = false
				break
			}
		}
		if !matches {
			continue
		}
		for _, slug := range directory.Slugs {
			if id := ids[slug]; id != "" && !seen[id] {
				matched = append(matched, id)
				seen[id] = true
			}
		}
	}
	if directoryID == "unclassified" {
		filter.ExcludeIDs = matched
	} else {
		filter.IncludeIDs = matched
	}
	return nil
}
