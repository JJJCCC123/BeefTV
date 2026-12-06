package folderflow

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/google/uuid"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

func (s *Service) authorize(owner string) error {
	if owner == "" || owner != s.owner {
		return kernel.Forbidden("制作计划不属于当前工作区")
	}
	return nil
}
func (s *Service) read() ([]Flow, error) {
	rows, err := s.store.FolderFlows(s.owner)
	if err != nil {
		return nil, err
	}
	flows := make([]Flow, 0, len(rows))
	for _, row := range rows {
		var flow Flow
		if err := json.Unmarshal([]byte(row.Snapshot), &flow); err != nil {
			flows = append(flows, Flow{Config: Config{ID: row.ID, Name: "制作计划记录不可读"}, Status: "unavailable", Error: "请检查工作区备份；原记录保留，其他计划继续", Items: []Item{}, Revision: row.Revision})
			continue
		}
		for _, item := range flow.Items {
			if item.FolderIndex < 0 || item.FolderIndex >= len(flow.Folders) || item.CanvasID != flow.Folders[item.FolderIndex].CanvasID {
				flow.Status = "unavailable"
				flow.Error = "素材关联记录不可读，原记录保留，请检查工作区备份"
				break
			}
		}
		flow.Revision = row.Revision
		flows = append(flows, flow)
	}
	return flows, nil
}
func (s *Service) save(flow *Flow) error {
	prior := flow.Revision
	flow.Revision++
	data, err := json.Marshal(flow)
	if err != nil {
		flow.Revision = prior
		return err
	}
	err = s.store.SaveFolderFlow(&model.FolderFlow{ID: flow.ID, UserID: s.owner, Status: flow.Status, Snapshot: string(data), Revision: flow.Revision}, prior)
	if err != nil {
		flow.Revision = prior
	}
	return err
}
func (s *Service) List(owner string) ([]Flow, error) {
	if err := s.authorize(owner); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.lastErr != nil {
		return nil, kernel.NewAppError(500, "制作调度读取或保存失败，已停止继续派发，正在重试")
	}
	return s.read()
}
func (s *Service) Plan(owner string, cfg Config) (Flow, error) {
	if err := s.authorize(owner); err != nil {
		return Flow{}, err
	}
	if _, err := uuid.Parse(cfg.ID); err != nil {
		return Flow{}, kernel.BadAuthRequest("制作计划需要稳定的 UUID 编号，重试时复用")
	}
	if strings.TrimSpace(cfg.Name) == "" || len([]rune(cfg.Name)) > 160 || len(cfg.Folders) < 1 || len(cfg.Folders) > 100 || cfg.Concurrency < 1 || cfg.Concurrency > 100 {
		return Flow{}, kernel.BadAuthRequest("请填写计划名、1 至 100 个文件夹和 1 至 100 个并行画布")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	flows, err := s.read()
	if err != nil {
		return Flow{}, err
	}
	for _, flow := range flows {
		if flow.ID == cfg.ID {
			a, _ := json.Marshal(flow.Config)
			b, _ := json.Marshal(cfg)
			if string(a) != string(b) {
				return Flow{}, kernel.NewAppError(409, "同一计划编号不能用于不同配置")
			}
			return flow, nil
		}
	}
	flow := Flow{Config: cfg, Status: "draft", Items: []Item{}}
	files := make([][]os.DirEntry, len(cfg.Folders))
	seen := map[string]bool{}
	total := 0
	rounds := 0
	for i, folder := range cfg.Folders {
		if folder.CanvasID == "" || folder.CanvasID == "workspace" || seen[folder.CanvasID] || folder.Name == "" || folder.Instructions == "" || len(folder.Instructions) > 64<<10 || folder.PerRound < 1 || folder.Rounds < 1 || folder.PerRound > 10000 || folder.Rounds > 10000 || len(folder.Actors) < 1 || len(folder.Actors) > 100 || len(folder.Skills) > 20 {
			return Flow{}, kernel.BadAuthRequest("每个文件夹须绑定不同画布，配置演员、制作步骤、每轮数量和轮数")
		}
		seen[folder.CanvasID] = true
		total += folder.PerRound * folder.Rounds
		if total > 10000 {
			return Flow{}, kernel.BadAuthRequest("一份制作计划最多 10000 条素材，请拆成多个计划")
		}
		if err := s.driver.Validate(owner, folder); err != nil {
			return Flow{}, err
		}
		if !filepath.IsAbs(folder.Directory) {
			return Flow{}, kernel.BadAuthRequest("输入目录必须是绝对路径")
		}
		entries, err := os.ReadDir(folder.Directory)
		if err != nil {
			return Flow{}, kernel.BadAuthRequest("输入目录无法读取，请检查目录及权限")
		}
		for _, entry := range entries {
			if entry.Type().IsRegular() && strings.Contains("|.mp4|.mov|.mkv|.webm|.avi|.m4v|", "|"+strings.ToLower(filepath.Ext(entry.Name()))+"|") {
				files[i] = append(files[i], entry)
			}
		}
		sort.Slice(files[i], func(a, b int) bool { return naturalLess(files[i][a].Name(), files[i][b].Name()) })
		if len(files[i]) == 0 || !folder.RepeatSources && len(files[i]) < folder.PerRound*folder.Rounds {
			return Flow{}, kernel.BadAuthRequest(fmt.Sprintf("%s 的视频数量不足；请降低数量或明确允许循环使用素材", folder.Name))
		}
		if err := validateReferences(folder); err != nil {
			return Flow{}, err
		}
		rounds = max(rounds, folder.Rounds)
	}
	for round := 1; round <= rounds; round++ {
		for index, folder := range cfg.Folders {
			if round > folder.Rounds {
				continue
			}
			for n := 0; n < folder.PerRound; n++ {
				file := files[index][((round-1)*folder.PerRound+n)%len(files[index])]
				info, err := file.Info()
				if err != nil {
					return Flow{}, err
				}
				flow.Items = append(flow.Items, Item{ID: uuid.NewString(), CanvasID: folder.CanvasID, FolderIndex: index, Round: round, Number: n + 1, Source: filepath.Join(folder.Directory, file.Name()), Size: info.Size(), Modified: info.ModTime().UnixNano(), Status: "pending", Stage: "pending", TaskIDs: []string{}})
			}
		}
	}
	if err := s.save(&flow); err != nil {
		return Flow{}, err
	}
	return flow, nil
}
func existingFile(path string) bool {
	if !filepath.IsAbs(path) {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular()
}

func validateReferences(folder Folder) error {
	roles := map[string]bool{}
	for _, actor := range folder.Actors {
		role := strings.TrimSpace(actor.Role)
		if role == "" || roles[role] || !existingFile(actor.Reference) {
			return kernel.BadAuthRequest("每个演员须有唯一角色名称和可读取的脸部参考文件")
		}
		roles[role] = true
	}
	if folder.ReferenceAudio != "" && !existingFile(folder.ReferenceAudio) {
		return kernel.BadAuthRequest("参考音频文件无法读取")
	}
	return nil
}

// Compare digit runs without integer conversion (including arbitrarily long names).
func naturalLess(a, b string) bool {
	a, b = strings.ToLower(a), strings.ToLower(b)
	for i, j := 0, 0; i < len(a) && j < len(b); {
		if a[i] >= '0' && a[i] <= '9' && b[j] >= '0' && b[j] <= '9' {
			x, y := i, j
			for i < len(a) && a[i] >= '0' && a[i] <= '9' {
				i++
			}
			for j < len(b) && b[j] >= '0' && b[j] <= '9' {
				j++
			}
			aa, bb := strings.TrimLeft(a[x:i], "0"), strings.TrimLeft(b[y:j], "0")
			if len(aa) != len(bb) {
				return len(aa) < len(bb)
			}
			if aa != bb {
				return aa < bb
			}
			if i-x != j-y {
				return i-x < j-y
			}
			continue
		}
		if a[i] != b[j] {
			return a[i] < b[j]
		}
		i++
		j++
	}
	return a < b
}
