package skills

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

type ManagerSyncStatus struct {
	Running      bool       `json:"running"`
	Total        int        `json:"total"`
	Completed    int        `json:"completed"`
	Updated      int        `json:"updated"`
	Removed      int64      `json:"removed"`
	Errors       []string   `json:"errors"`
	LastSyncedAt *time.Time `json:"lastSyncedAt,omitempty"`
	Error        string     `json:"error,omitempty"`
}

type managerMirrorState struct {
	sync.RWMutex
	status  map[string]ManagerSyncStatus
	workers map[string]chan struct{}
}

func newManagerMirrorState() *managerMirrorState {
	return &managerMirrorState{status: map[string]ManagerSyncStatus{}, workers: map[string]chan struct{}{}}
}

func (s *Service) managerSyncStatus(userID string) ManagerSyncStatus {
	s.managerMirror.RLock()
	defer s.managerMirror.RUnlock()
	result := s.managerMirror.status[userID]
	result.Errors = append([]string{}, result.Errors...)
	return result
}

func (s *Service) setManagerSyncStatus(userID string, status ManagerSyncStatus) {
	s.managerMirror.Lock()
	defer s.managerMirror.Unlock()
	status.Errors = append([]string{}, status.Errors...)
	s.managerMirror.status[userID] = status
}

// StartManagerSync is owned by the existing service worker lifecycle.
func (s *Service) StartManagerSync(userID string) {
	if strings.TrimSpace(userID) == "" {
		return
	}
	s.managerMirror.Lock()
	if trigger := s.managerMirror.workers[userID]; trigger != nil {
		select {
		case trigger <- struct{}{}:
		default:
		}
		s.managerMirror.Unlock()
		return
	}
	trigger := make(chan struct{}, 1)
	s.managerMirror.workers[userID] = trigger
	s.managerMirror.Unlock()
	started := s.runWorkerLoop(func(ctx context.Context) {
		defer func() { s.managerMirror.Lock(); delete(s.managerMirror.workers, userID); s.managerMirror.Unlock() }()
		timer := time.NewTicker(30 * time.Second)
		defer timer.Stop()
		for {
			_, _ = s.SyncManager(ctx, userID)
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
			case <-trigger:
			}
		}
	})
	if !started {
		s.managerMirror.Lock()
		delete(s.managerMirror.workers, userID)
		s.managerMirror.Unlock()
	}
}

// SyncManager follows the connected source. Retired packages remain on disk.
func (s *Service) SyncManager(ctx context.Context, userID string) (status ManagerSyncStatus, err error) {
	if strings.TrimSpace(userID) == "" {
		return status, kernel.Forbidden("缺少工作区身份")
	}
	s.managerSync.Lock()
	defer s.managerSync.Unlock()
	status = ManagerSyncStatus{Running: true, Errors: []string{}, LastSyncedAt: s.managerSyncStatus(userID).LastSyncedAt}
	s.setManagerSyncStatus(userID, status)
	defer func() {
		status.Running = false
		if err != nil {
			status.Error = "中央库同步未完成，保留上次可用技能：" + err.Error()
		} else {
			now := time.Now()
			status.LastSyncedAt = &now
		}
		s.setManagerSyncStatus(userID, status)
	}()
	catalog, err := s.ManagerCatalog(userID)
	if err != nil || catalog.Root == "" {
		return status, err
	}
	rows, err := s.repo.ManagerSkills(userID)
	if err != nil {
		return status, err
	}
	existing := map[string]model.Skill{}
	for _, row := range rows {
		if managerIdentity(userID, catalog.Root, row.SourceSubdir) == row.ID {
			existing[row.SourceSubdir] = row
		}
	}
	status.Total = len(catalog.Skills)
	s.setManagerSyncStatus(userID, status)
	for _, item := range catalog.Skills {
		if err = ctx.Err(); err != nil {
			return status, err
		}
		if item.Error != "" {
			status.Errors = append(status.Errors, item.Name+"："+item.Error)
		} else if syncErr := s.importManagerSkill(userID, catalog.Root, item.Slug); syncErr != nil {
			status.Errors = append(status.Errors, item.Name+"："+syncErr.Error())
		} else {
			next, lookupErr := s.repo.Skill(managerIdentity(userID, catalog.Root, item.Slug))
			if lookupErr != nil {
				return status, lookupErr
			}
			old := existing[item.Slug]
			if old.Status != 1 || old.ContentHash != next.ContentHash {
				status.Updated++
			}
		}
		status.Completed++
		s.setManagerSyncStatus(userID, status)
	}
	if err = ctx.Err(); err != nil {
		return status, err
	}
	// Recheck the root before interpreting missing directories as deletions.
	if _, err = managerDirectory(catalog.Root); err != nil {
		return status, err
	}
	removed := []string{}
	for slug, row := range existing {
		if row.Status != 1 {
			continue
		}
		_, statErr := os.Lstat(filepath.Join(catalog.Root, slug))
		if errors.Is(statErr, os.ErrNotExist) {
			removed = append(removed, row.ID)
		} else if statErr != nil {
			return status, statErr
		}
	}
	status.Removed, err = s.repo.RetireManagerSkills(userID, removed)
	return status, err
}
