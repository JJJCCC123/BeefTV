package skills

import (
	"encoding/json"
	"infinite-canvas/backend/internal/kernel"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type ManagerDirectory struct {
	ID          string   `json:"id"`
	Path        []string `json:"path"`
	Description string   `json:"description,omitempty"`
	Slugs       []string `json:"slugs"`
	Order       int      `json:"order"`
}

// Manager exports its category structure as sidecars. Read those instead of
// inventing categories from skill names or opening its live SQLite database.
func readManagerDirectories(root string, skills []ManagerSkill) ([]ManagerDirectory, error) {
	result := []ManagerDirectory{}
	base := filepath.Join(root, ".skills-manager")
	read := func(path string, target any) error {
		resolved, err := filepath.EvalSymlinks(path)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, resolved)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return kernel.BadAuthRequest("分类资料不能链接到中央库之外")
		}
		data, err := os.ReadFile(resolved)
		if err != nil {
			return err
		}
		return json.Unmarshal(data, target)
	}
	metadata, err := os.ReadDir(filepath.Join(base, "skills"))
	if os.IsNotExist(err) {
		return result, nil
	}
	if err != nil {
		return nil, err
	}
	available, ids := map[string]bool{}, map[string]string{}
	for _, item := range skills {
		available[item.Slug] = true
	}
	for _, entry := range metadata {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		var item struct {
			ID   string `json:"skill_id"`
			Path string `json:"path"`
		}
		if err := read(filepath.Join(base, "skills", entry.Name()), &item); err != nil {
			return nil, err
		}
		if available[item.Path] {
			ids[item.ID] = item.Path
		}
	}
	entries, err := os.ReadDir(filepath.Join(base, "scenarios"))
	if os.IsNotExist(err) {
		return result, nil
	}
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		var item struct {
			ID          string `json:"scenario_id"`
			Name        string `json:"name"`
			Description string `json:"description"`
			Order       int    `json:"sort_order"`
		}
		if err := read(filepath.Join(base, "scenarios", entry.Name()), &item); err != nil {
			return nil, err
		}
		if item.ID == "" || filepath.Base(item.ID) != item.ID || strings.ContainsAny(item.ID, `/\:`) {
			return nil, kernel.BadAuthRequest("分类标识无效")
		}
		parts := strings.Split(item.Name, " / ")
		for i := range parts {
			parts[i] = strings.TrimSpace(parts[i])
		}
		dir := ManagerDirectory{ID: item.ID, Path: parts, Description: item.Description, Order: item.Order, Slugs: []string{}}
		links, err := os.ReadDir(filepath.Join(base, "scenario-skills", item.ID))
		if err != nil && !os.IsNotExist(err) {
			return nil, err
		}
		type link struct {
			ID    string `json:"skill_id"`
			Order int    `json:"sort_order"`
		}
		ordered := []link{}
		for _, file := range links {
			if file.IsDir() || !strings.HasSuffix(file.Name(), ".json") {
				continue
			}
			var ref link
			if err := read(filepath.Join(base, "scenario-skills", item.ID, file.Name()), &ref); err != nil {
				return nil, err
			}
			if ids[ref.ID] != "" {
				ordered = append(ordered, ref)
			}
		}
		sort.SliceStable(ordered, func(i, j int) bool { return ordered[i].Order < ordered[j].Order })
		for _, ref := range ordered {
			dir.Slugs = append(dir.Slugs, ids[ref.ID])
		}
		result = append(result, dir)
	}
	sort.SliceStable(result, func(i, j int) bool {
		if result[i].Order == result[j].Order {
			return strings.Join(result[i].Path, "/") < strings.Join(result[j].Path, "/")
		}
		return result[i].Order < result[j].Order
	})
	return result, nil
}
