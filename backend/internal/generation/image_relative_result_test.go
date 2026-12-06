package generation

import "testing"

func TestImageDataURLsResolvesProviderRelativeResults(t *testing.T) {
	payload := ImageResponse{Data: []map[string]interface{}{
		{"url": "/v1/assets/original/0"},
		{"url": "https://cdn.example/image.png"},
		{"b64_json": "fixture"},
	}}
	images, err := ImageDataURLs(payload, "https://provider.example/v1/images/generations")
	if err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{
		"https://provider.example/v1/assets/original/0",
		"https://cdn.example/image.png",
		"data:image/png;base64,fixture",
	} {
		if got := images[i]["dataUrl"]; got != want {
			t.Errorf("image %d = %q, want %q", i, got, want)
		}
	}
}
