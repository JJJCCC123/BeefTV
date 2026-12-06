package repository

import (
	"infinite-canvas/backend/internal/model"
	"time"
)

func (r *Repository) LocalChatSchedules(owner, provider, scope string) ([]model.LocalChatSchedule, error) {
	rows := []model.LocalChatSchedule{}
	q := r.db.Where("user_id = ? AND provider = ?", owner, provider)
	if scope != "" {
		q = q.Where("scope = ?", scope)
	}
	err := q.Order("created_at, id").Find(&rows).Error
	return rows, err
}

func (r *Repository) LocalChatSchedule(owner, provider, id string) (model.LocalChatSchedule, error) {
	var row model.LocalChatSchedule
	err := r.db.Where("user_id = ? AND provider = ? AND id = ?", owner, provider, id).First(&row).Error
	return row, err
}

func (r *Repository) CreateLocalChatSchedule(row *model.LocalChatSchedule) error {
	return r.db.Create(row).Error
}

func (r *Repository) UpdateLocalChatSchedule(owner, provider, id string, fields map[string]any) error {
	return r.db.Model(&model.LocalChatSchedule{}).Where("user_id = ? AND provider = ? AND id = ?", owner, provider, id).Updates(fields).Error
}

func (r *Repository) DeleteLocalChatSchedule(owner, provider, id string) error {
	return r.db.Where("user_id = ? AND provider = ? AND id = ?", owner, provider, id).Delete(&model.LocalChatSchedule{}).Error
}

// Compare-and-claim protects dispatch from overlapping ticks or requests.
func (r *Repository) ClaimLocalChatSchedule(owner, provider, id string, now time.Time) (bool, error) {
	q := r.db.Model(&model.LocalChatSchedule{}).
		Where("user_id = ? AND provider = ? AND id = ? AND enabled = ? AND next_run_at <= ? AND last_status NOT IN ?", owner, provider, id, true, now, []string{"dispatching", "running"}).
		Updates(map[string]any{"last_status": "dispatching", "last_run_at": now, "last_error": ""})
	return q.RowsAffected == 1, q.Error
}
