package repository

import "infinite-canvas/backend/internal/model"

func (r *Repository) LocalChatCanvases(owner, query, folderID string, offset, limit int) ([]model.CanvasProject, int64, error) {
	base := r.db.Model(&model.CanvasProject{}).Where("user_id = ?", owner)
	if folderID == "__unfiled__" {
		base = base.Where("library_folder_id = '' OR library_folder_id IS NULL")
	} else if folderID != "" {
		base = base.Where("library_folder_id = ?", folderID)
	}
	if query != "" {
		base = base.Where("INSTR(LOWER(title), LOWER(?)) > 0", query)
	}
	var count int64
	if err := base.Count(&count).Error; err != nil {
		return nil, 0, err
	}
	rows := []model.CanvasProject{}
	// Progress writes must not reshuffle the eight monitoring windows.
	err := base.Select("id", "title", "library_folder_id", "revision", "updated_at").Order("created_at desc, id asc").Offset(offset).Limit(limit).Find(&rows).Error
	return rows, count, err
}
