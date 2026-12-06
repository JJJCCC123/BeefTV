package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"infinite-canvas/backend/internal/bootstrap"
)

// Native directory choices stay on this machine and are keyed by canvas identity.
type CanvasExportDirectory struct {
	Directory string `json:"directory"`
	Cancelled bool   `json:"cancelled,omitempty"`
}

type canvasExportFile struct {
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	Modified int64  `json:"modified"`
}

type canvasExportEntry struct {
	Directory string                      `json:"directory"`
	Files     map[string]canvasExportFile `json:"files,omitempty"`
}

func (a *DesktopApp) CanvasExportDirectory(canvasID string) (CanvasExportDirectory, error) {
	a.batchSaveMu.Lock()
	defer a.batchSaveMu.Unlock()
	entries, _, err := a.readCanvasExports(canvasID)
	return CanvasExportDirectory{Directory: entries[canvasID].Directory}, err
}

func (a *DesktopApp) ChooseCanvasExportDirectory(canvasID string) (CanvasExportDirectory, error) {
	ctx, err := a.dialogContext()
	if err != nil {
		return CanvasExportDirectory{}, err
	}
	a.batchSaveMu.Lock()
	defer a.batchSaveMu.Unlock()
	entries, configPath, err := a.readCanvasExports(canvasID)
	if err != nil {
		return CanvasExportDirectory{}, err
	}
	chosen, err := a.promptSaveDirectory(ctx)
	if err != nil {
		return CanvasExportDirectory{}, err
	}
	if strings.TrimSpace(chosen) == "" {
		return CanvasExportDirectory{Directory: entries[canvasID].Directory, Cancelled: true}, nil
	}
	directory, err := a.validateAutoDownloadCustomDirectory(chosen)
	if err != nil {
		return CanvasExportDirectory{}, err
	}
	if entries[canvasID].Directory != directory {
		entries[canvasID] = canvasExportEntry{Directory: directory}
	}
	if err := writeCanvasExports(configPath, entries); err != nil {
		return CanvasExportDirectory{}, err
	}
	return CanvasExportDirectory{Directory: directory}, nil
}

// SaveCanvasExportMedia uses the chosen canvas directory and streams an owned
// resource directly to disk. A durable receipt makes repeat observations safe.
func (a *DesktopApp) SaveCanvasExportMedia(canvasID, resourceID, fileName, expectedDirectory string) (AutoDownloadSaveResult, error) {
	if strings.TrimSpace(resourceID) == "" || strings.TrimSpace(fileName) == "" {
		return AutoDownloadSaveResult{}, errors.New("缺少导出资源或文件名称")
	}
	a.batchSaveMu.Lock()
	defer a.batchSaveMu.Unlock()
	entries, configPath, err := a.readCanvasExports(canvasID)
	if err != nil {
		return AutoDownloadSaveResult{}, err
	}
	entry := entries[canvasID]
	if entry.Directory == "" {
		return AutoDownloadSaveResult{}, errors.New("请先为这张画布选择导出文件夹")
	}
	directory, err := a.validateAutoDownloadCustomDirectory(entry.Directory)
	if err != nil {
		return AutoDownloadSaveResult{}, err
	}
	if expectedDirectory != "" && filepath.Clean(expectedDirectory) != directory {
		return AutoDownloadSaveResult{}, errors.New("画布导出位置已变化，请重新保存这组成片和封面")
	}
	name := bootstrap.SanitizeSaveFileName(fileName)
	receiptKey := resourceID + "\x00" + name
	if receipt, ok := entry.Files[receiptKey]; ok && filepath.Base(receipt.Name) == receipt.Name {
		dest := filepath.Join(directory, receipt.Name)
		info, statErr := os.Lstat(dest)
		if statErr == nil && info.Mode().IsRegular() && info.Size() == receipt.Size && info.ModTime().UnixNano() == receipt.Modified {
			return AutoDownloadSaveResult{SavedPath: dest, Directory: directory}, nil
		}
	}
	for suffix := 0; suffix < maxBatchCollisionTries; suffix++ {
		candidate := name
		if suffix > 0 {
			candidate = bootstrap.AppendUniqueSaveFileSuffix(name, suffix)
		}
		dest := filepath.Join(directory, candidate)
		if filepath.Dir(dest) != directory {
			return AutoDownloadSaveResult{}, errors.New("导出文件名称无效")
		}
		if err := a.copyMediaExclusive(resourceID, dest); errors.Is(err, os.ErrExist) {
			continue
		} else if err != nil {
			return AutoDownloadSaveResult{}, err
		}
		info, err := os.Stat(dest)
		if err != nil {
			return AutoDownloadSaveResult{}, errors.New("无法核对已导出的文件")
		}
		if entry.Files == nil {
			entry.Files = make(map[string]canvasExportFile)
		}
		entry.Files[receiptKey] = canvasExportFile{Name: candidate, Size: info.Size(), Modified: info.ModTime().UnixNano()}
		entries[canvasID] = entry
		if err := writeCanvasExports(configPath, entries); err != nil {
			_ = os.Remove(dest)
			return AutoDownloadSaveResult{}, err
		}
		return AutoDownloadSaveResult{SavedPath: dest, Directory: directory}, nil
	}
	return AutoDownloadSaveResult{}, errors.New("同名文件过多，请更换导出文件夹")
}

func (a *DesktopApp) readCanvasExports(canvasID string) (map[string]canvasExportEntry, string, error) {
	if strings.TrimSpace(canvasID) == "" || len(canvasID) > 256 {
		return nil, "", errors.New("缺少有效画布标识")
	}
	a.mu.RLock()
	dataDir := strings.TrimSpace(a.dataDir)
	a.mu.RUnlock()
	if dataDir == "" {
		return nil, "", errors.New("工作区尚未就绪")
	}
	configPath := filepath.Join(dataDir, "canvas-media-exports.json")
	entries := make(map[string]canvasExportEntry)
	body, err := os.ReadFile(configPath)
	if errors.Is(err, os.ErrNotExist) {
		return entries, configPath, nil
	}
	if err != nil {
		return nil, "", errors.New("无法读取画布导出设置")
	}
	if json.Unmarshal(body, &entries) != nil || entries == nil {
		return nil, "", errors.New("画布导出设置已损坏，请检查工作区")
	}
	return entries, configPath, nil
}

func writeCanvasExports(configPath string, entries map[string]canvasExportEntry) error {
	body, err := json.Marshal(entries)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(configPath), ".canvas-exports-*")
	if err != nil {
		return errors.New("无法保存画布导出设置")
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	if _, err := tmp.Write(body); err != nil {
		return err
	}
	if err := tmp.Sync(); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), configPath)
}
