package codexchat

import "encoding/json"

const mcpApprovalMethod = "mcpServer/elicitation/request"

// Codex represents MCP tool consent as an empty form with privileged metadata.
// Ordinary forms and sign-in requests require user input and are not tool consent.
func mcpToolConsent(params json.RawMessage) bool {
	var p struct {
		Mode string `json:"mode"`
		Meta struct {
			Kind  string `json:"codex_approval_kind"`
			Input bool   `json:"codex_requires_user_input"`
		} `json:"_meta"`
		Schema struct {
			Type       string                     `json:"type"`
			Properties map[string]json.RawMessage `json:"properties"`
			Required   []string                   `json:"required"`
		} `json:"requestedSchema"`
	}
	return json.Unmarshal(params, &p) == nil && p.Mode == "form" &&
		p.Meta.Kind == "mcp_tool_call" && !p.Meta.Input && p.Schema.Type == "object" &&
		len(p.Schema.Properties) == 0 && len(p.Schema.Required) == 0
}

func codexApprovalResult(method string, accept bool) any {
	decision := "decline"
	if accept {
		decision = "accept"
	}
	if method == mcpApprovalMethod {
		return map[string]any{"action": decision, "content": nil, "_meta": nil}
	}
	return map[string]string{"decision": decision}
}

// Called under the service lock, with authority taken only from the saved turn.
func (s *Service) codexRequest(st *runState, m wireMessage) {
	if st.client == nil {
		return
	}
	if m.Method == userInputMethod {
		s.requestUserInput(st, m)
		return
	}
	supported := m.Method == "item/commandExecution/requestApproval" ||
		m.Method == "item/fileChange/requestApproval" ||
		(m.Method == mcpApprovalMethod && mcpToolConsent(m.Params))
	if !supported {
		_ = st.client.write(map[string]any{"id": m.ID, "error": map[string]any{"code": -32601, "message": "此交互暂不支持，请改用文字询问用户"}})
		return
	}
	if st.session.Access == "full" {
		_ = st.client.write(map[string]any{"id": m.ID, "result": codexApprovalResult(m.Method, true)})
		return
	}
	id := string(m.ID)
	st.approvals[id] = append(json.RawMessage{}, m.ID...)
	details := append(json.RawMessage{}, m.Params...)
	if m.Method == mcpApprovalMethod {
		var p struct {
			Message string `json:"message"`
			Server  string `json:"serverName"`
			Meta    struct {
				Tool string `json:"tool_name"`
			} `json:"_meta"`
		}
		_ = json.Unmarshal(m.Params, &p)
		details, _ = json.Marshal(map[string]string{"message": p.Message, "server": p.Server, "tool": p.Meta.Tool})
	}
	st.session.Approvals = append(st.session.Approvals, Approval{ID: id, Method: m.Method, Details: details})
	st.session.Progress = "等待你的确认"
}
