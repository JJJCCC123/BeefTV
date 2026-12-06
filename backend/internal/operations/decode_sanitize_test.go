package operations

import "testing"

func TestSanitizeForClientPreservesRulesAndRedactsOnlyURLSecrets(t *testing.T) {
	for _, tt := range []struct{ name, input, want string }{
		{"question in rule", "检查 C?/H?，统计 token 后输出完整 JSON", "检查 C?/H?，统计 token 后输出完整 JSON"},
		{"safe query", "https://example.test/help?topic=token", "https://example.test/help?topic=token"},
		{"secret query", "https://example.test/media?token=private&size=1", "https://example.test/media"},
		{"encoded secret key", "https://example.test/media?api%5Fkey=private", "https://example.test/media"},
		{"inline URL", "前文? 检查 https://example.test/media?token=private 后文必须保留", "前文? 检查 https://example.test/media 后文必须保留"},
		{"two URLs", "https://example.test/a?token=one https://example.test/b?secret=two 完整结尾", "https://example.test/a https://example.test/b 完整结尾"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := sanitizeForClient(tt.input); got != tt.want {
				t.Fatalf("sanitized content = %q, want %q", got, tt.want)
			}
		})
	}
	got := sanitizeForClient(map[string]any{"api_key": "private", "nodes": []any{map[string]any{"prompt": "C?/H? token 合同"}}}).(map[string]any)
	if got["api_key"] != "[redacted]" || got["nodes"].([]any)[0].(map[string]any)["prompt"] != "C?/H? token 合同" {
		t.Fatal("nested rule or secret field was handled incorrectly")
	}
}
