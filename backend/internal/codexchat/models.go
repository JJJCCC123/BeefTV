package codexchat

import "context"

// The catalog default can differ from the user's effective local configuration.
func readCodexModels(ctx context.Context, client *rpcClient, cwd string) ([]Model, string, string, error) {
	var settings struct {
		Config struct {
			Model           string `json:"model"`
			ReasoningEffort string `json:"model_reasoning_effort"`
		} `json:"config"`
	}
	if err := client.call(ctx, "config/read", map[string]any{"cwd": cwd, "includeLayers": false}, &settings); err != nil {
		return nil, "", "", err
	}
	models := []Model{}
	params := map[string]any{"limit": 100}
	for {
		var page struct {
			Data       []Model `json:"data"`
			NextCursor string  `json:"nextCursor"`
		}
		if err := client.call(ctx, "model/list", params, &page); err != nil {
			return nil, "", "", err
		}
		models = append(models, page.Data...)
		if page.NextCursor == "" {
			break
		}
		params["cursor"] = page.NextCursor
	}
	model := settings.Config.Model
	if model == "" {
		for _, item := range models {
			if item.Default {
				model = item.Model
				break
			}
		}
	}
	effort := settings.Config.ReasoningEffort
	if effort == "" {
		for _, item := range models {
			if item.Model == model {
				effort = item.DefaultReasoningEffort
				break
			}
		}
	}
	return models, model, effort, nil
}
