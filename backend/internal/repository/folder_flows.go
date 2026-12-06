package repository

import (
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

func (r *Repository) FolderFlows(owner string) ([]model.FolderFlow, error) {
	rows := []model.FolderFlow{}
	err := r.db.Where("user_id = ?", owner).Order("created_at, id").Find(&rows).Error
	return rows, err
}

func (r *Repository) SaveFolderFlow(row *model.FolderFlow, expected int64) error {
	if expected == 0 {
		return r.db.Create(row).Error
	}
	q := r.db.Model(&model.FolderFlow{}).Where("id = ? AND user_id = ? AND revision = ?", row.ID, row.UserID, expected).
		Updates(map[string]any{"status": row.Status, "snapshot": row.Snapshot, "revision": row.Revision})
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 {
		return kernel.NewAppError(409, "制作队列已更新，请刷新后继续")
	}
	return nil
}
