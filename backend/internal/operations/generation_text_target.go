package operations

import "strings"

func supportedGenerationKind(kind string) bool {
	return kind == "text" || kind == "image" || kind == "video" || kind == "audio"
}

func isTextGenerationInput(node map[string]any) bool {
	switch dependencyString(node, "type") {
	case "text", "markdown", "html", "svg", "skill":
		return true
	}
	return false
}

// textGenerationPrompt freezes the actual upstream text, rather than a prior
// chat summary or another canvas's result. A changed source invalidates the
// existing generation order through the ordinary target comparison.
func textGenerationPrompt(graph generationDependencyGraph, nodeID, prompt string) (string, error) {
	meta := dependencyMetadata(graph.nodes[nodeID])
	if instruction := strings.TrimSpace(dependencyString(meta, "generationInstruction")); instruction != "" {
		prompt = "【本次执行任务】\n" + instruction + "\n\n【节点原文】\n" + prompt
	}
	ids := graph.selectedReferences(nodeID, "text")
	if refs, ok := meta["referenceNodeIds"].([]any); ok {
		for _, ref := range refs {
			if id, ok := ref.(string); ok {
				ids = append(ids, id)
			}
		}
	}
	for _, id := range uniqueOrderedIDs(ids) {
		node := graph.nodes[id]
		if node == nil || id == nodeID {
			return "", InvalidArg("node_not_in_canvas", "文字节点引用了当前画布中不存在或自身的节点: "+id)
		}
		if isTextGenerationInput(node) {
			body := dependencyString(dependencyMetadata(node), "content")
			status := dependencyString(dependencyMetadata(node), "taskStatus")
			if strings.TrimSpace(body) == "" || !graph.ready(id, map[string]bool{}) || status == "failed" || status == "cancelled" {
				return "", PreconditionFailed("generation_dependencies_not_ready", "上游文字节点尚无已完成正文: "+dependencyString(node, "title"), nil)
			}
			token := "@[node:" + id + "]"
			if strings.Contains(prompt, token) {
				prompt = strings.ReplaceAll(prompt, token, body)
			} else {
				prompt += "\n\n【上游节点：" + dependencyString(node, "title") + "】\n" + body
			}
		}
	}
	return prompt, nil
}
