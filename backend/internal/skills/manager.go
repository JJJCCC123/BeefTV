package skills

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

const skillSourceTypeManager = "manager"

type ManagerSkill struct {
	Slug        string `json:"slug"`
	Name        string `json:"name"`
	Description string `json:"description"`
	SkillID     string `json:"skillId,omitempty"`
	Installed   bool   `json:"installed"`
	Error       string `json:"error,omitempty"`
}

type ManagerCatalog struct {
	Root        string             `json:"root"`
	Skills      []ManagerSkill     `json:"skills"`
	Directories []ManagerDirectory `json:"directories"`
	Sync        ManagerSyncStatus  `json:"sync"`
}

func managerSettingKey(userID string) string { return "skills_manager_root_" + userID }

func (s *Service) managerRoot(userID string) (string, error) {
	setting, err := s.repo.LookupSystemSetting(managerSettingKey(userID))
	if err != nil || setting == nil {
		return "", err
	}
	var root string
	if err := json.Unmarshal([]byte(setting.ValueJSON), &root); err != nil {
		return "", err
	}
	return root, nil
}

func managerDirectory(root string) (string, error) {
	root = strings.TrimSpace(root)
	if !filepath.IsAbs(root) {
		return "", kernel.BadAuthRequest("请填写 Skills Manager 中央技能目录的完整路径")
	}
	resolved, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", kernel.BadAuthRequest("Skills Manager 技能目录不可读取，请确认目录存在且有读取权限")
	}
	info, err := os.Stat(resolved)
	if err != nil || !info.IsDir() {
		return "", kernel.BadAuthRequest("Skills Manager 路径必须是目录")
	}
	return filepath.Clean(resolved), nil
}

func managerSkillDirectory(root, slug string) (string, error) {
	if slug == "" || strings.HasPrefix(slug, ".") || filepath.Base(slug) != slug || strings.ContainsAny(slug, `/\:`) {
		return "", kernel.BadAuthRequest("技能目录名无效")
	}
	dir := filepath.Join(root, slug)
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return "", kernel.BadAuthRequest("技能源目录不存在或不可读取")
	}
	rel, err := filepath.Rel(root, resolved)
	if err != nil || rel != slug {
		return "", kernel.BadAuthRequest("技能目录不能链接到中央库之外")
	}
	return resolved, nil
}

func managerIdentity(userID, root, slug string) string {
	hash := sha256.Sum256([]byte(userID + "\x00" + root + "\x00" + slug))
	return "manager-" + hex.EncodeToString(hash[:16])
}

// ManagerCatalog reads entry metadata without changing the connected source.
func (s *Service) ManagerCatalog(userID string) (*ManagerCatalog, error) {
	root, err := s.managerRoot(userID)
	if err != nil {
		return nil, err
	}
	if root == "" {
		return &ManagerCatalog{Skills: []ManagerSkill{}, Sync: s.managerSyncStatus(userID)}, nil
	}
	root, err = managerDirectory(root)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil, kernel.BadAuthRequest("无法读取 Skills Manager 技能目录")
	}
	result := &ManagerCatalog{Root: root, Skills: []ManagerSkill{}, Sync: s.managerSyncStatus(userID)}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".") || (!entry.IsDir() && entry.Type()&os.ModeSymlink == 0) {
			continue
		}
		item := ManagerSkill{Slug: entry.Name(), Name: entry.Name()}
		dir, dirErr := managerSkillDirectory(root, entry.Name())
		if dirErr != nil {
			item.Error = dirErr.Error()
		} else {
			info, statErr := os.Lstat(filepath.Join(dir, "SKILL.md"))
			if errors.Is(statErr, os.ErrNotExist) {
				continue
			}
			if statErr != nil || !info.Mode().IsRegular() || info.Size() > maxSkillPackageBytes {
				item.Error = "SKILL.md 不可读取或不是普通文件"
			} else if data, readErr := os.ReadFile(filepath.Join(dir, "SKILL.md")); readErr != nil {
				item.Error = "无法读取 SKILL.md"
			} else {
				meta := parseSkillPackageMetadata(data)
				if meta.Name != "" {
					item.Name = meta.Name
				}
				item.Description = meta.Description
			}
		}
		id := managerIdentity(userID, root, item.Slug)
		if row, lookupErr := s.repo.Skill(id); lookupErr == nil && row.OwnerID == userID {
			item.SkillID, item.Installed = id, true
		} else if lookupErr != nil && !errors.Is(lookupErr, gorm.ErrRecordNotFound) {
			return nil, lookupErr
		}
		result.Skills = append(result.Skills, item)
	}
	sort.Slice(result.Skills, func(i, j int) bool { return result.Skills[i].Name < result.Skills[j].Name })
	result.Directories, err = readManagerDirectories(root, result.Skills)
	if err != nil {
		return nil, err
	}
	return result, nil
}

// ManagerSkillPath resolves an explicit skill selection without modifying its source.
func (s *Service) ManagerSkillPath(userID, slug string) (string, error) {
	root, err := s.managerRoot(userID)
	if err != nil {
		return "", err
	}
	root, err = managerDirectory(root)
	if err != nil {
		return "", err
	}
	dir, err := managerSkillDirectory(root, slug)
	if err != nil {
		return "", err
	}
	path := filepath.Join(dir, "SKILL.md")
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return "", kernel.BadAuthRequest("技能文件不可读取")
	}
	return path, nil
}

func (s *Service) ConnectManager(userID, root string) (*ManagerCatalog, error) {
	s.managerSync.Lock()
	defer s.managerSync.Unlock()
	if strings.TrimSpace(userID) == "" {
		return nil, kernel.Forbidden("缺少工作区身份")
	}
	root, err := managerDirectory(root)
	if err != nil {
		return nil, err
	}
	value, _ := json.Marshal(root)
	if err := s.repo.SaveSystemSetting(&model.SystemSetting{Key: managerSettingKey(userID), ValueJSON: string(value)}); err != nil {
		return nil, err
	}
	s.StartManagerSync(userID)
	return s.ManagerCatalog(userID)
}

func (s *Service) ImportManagerSkill(userID, slug string) (*SkillItem, error) {
	s.managerSync.Lock()
	defer s.managerSync.Unlock()
	root, err := s.managerRoot(userID)
	if err != nil {
		return nil, err
	}
	root, err = managerDirectory(root)
	if err != nil {
		return nil, err
	}
	err = s.importManagerSkill(userID, root, slug)
	if err != nil {
		return nil, fmt.Errorf("接入 %s 失败：%w", slug, err)
	}
	return s.SkillDetail(userID, managerIdentity(userID, root, slug))
}

func (s *Service) importManagerSkill(userID, root, slug string) error {
	dir, err := managerSkillDirectory(root, slug)
	if err != nil {
		return err
	}
	id := managerIdentity(userID, root, slug)
	return s.repo.Transaction(func(repo *repository.Repository) error {
		if err := repo.RestoreManagerSkill(userID, id); err != nil {
			return err
		}
		return s.WithRepo(repo).syncDirectorySkill(skillDirSource{
			sourceType: skillSourceTypeManager, sourceURL: "manager://central", authorName: "Skills Manager", fallbackDescription: slug,
		}, userID, id, discoveredPluginSkillDir{slug: slug, dir: dir})
	})
}

func (s *Service) SyncManagerSkill(userID, id string) (*SkillItem, error) {
	skill, err := s.ownedSkill(userID, id)
	if err != nil {
		return nil, err
	}
	root, err := s.managerRoot(userID)
	if err != nil {
		return nil, err
	}
	root, err = managerDirectory(root)
	if err != nil {
		return nil, err
	}
	if skill.SourceType != skillSourceTypeManager || managerIdentity(userID, root, skill.SourceSubdir) != id {
		return nil, kernel.BadAuthRequest("该技能属于其他中央库，请先连接原 Skills Manager 目录")
	}
	return s.ImportManagerSkill(userID, skill.SourceSubdir)
}
