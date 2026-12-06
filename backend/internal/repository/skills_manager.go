package repository

import "infinite-canvas/backend/internal/model"

// ManagerSkills includes retired rows so a restored source keeps its versions.
func (r *Repository) ManagerSkills(userID string) ([]model.Skill, error) {
	var rows []model.Skill
	err := r.db.Where("owner_id = ? AND source_type = ?", userID, "manager").Find(&rows).Error
	return rows, err
}

func (r *Repository) RestoreManagerSkill(userID, id string) error {
	return r.db.Model(&model.Skill{}).Where("id = ? AND owner_id = ? AND source_type = ? AND sync_status = ? AND status = ?", id, userID, "manager", "source_removed", 0).
		Updates(map[string]any{"status": 1, "sync_status": "synced"}).Error
}

func (r *Repository) RetireManagerSkills(userID string, ids []string) (int64, error) {
	if len(ids) == 0 {
		return 0, nil
	}
	result := r.db.Model(&model.Skill{}).Where("id IN ? AND owner_id = ? AND source_type = ? AND status = ?", ids, userID, "manager", 1).
		Updates(map[string]any{"status": 0, "sync_status": "source_removed"})
	return result.RowsAffected, result.Error
}
