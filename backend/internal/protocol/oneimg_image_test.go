package protocol

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func oneIMGAdapter(t *testing.T) Adapter {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "plugin-packages", "oneimg-image", "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	providers, err := LoadInstalledProviders(raw)
	if err != nil || len(providers) != 1 {
		t.Fatalf("load OneIMG: %v, providers=%d", err, len(providers))
	}
	return providers[0]
}

func TestOneIMGImageDimensionsAndTiers(t *testing.T) {
	adapter := oneIMGAdapter(t)
	for _, tc := range []struct {
		name, size, quality, resolution, wantSize, wantRatio, wantTier, wantQuality string
	}{
		{name: "ratio and tier", size: "2:3", quality: "2K", wantRatio: "2:3", wantTier: "2k"},
		{name: "pixel size preserved", size: "3072x1728", quality: "high", wantSize: "3072x1728", wantQuality: "high"},
		{name: "resolution tier", size: "16:9", quality: "medium", resolution: "4k", wantRatio: "16:9", wantTier: "4k", wantQuality: "medium"},
		{name: "automatic size", size: "auto", quality: "auto"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			spec, err := adapter.BuildCreate(context.Background(), RequestContext{Request: GenerationRequest{
				Model: "provider-selected-model", Prompt: "a small orange cat", ImageCount: 1,
				AspectRatio: tc.size, Quality: tc.quality, Resolution: tc.resolution,
			}})
			if err != nil {
				t.Fatal(err)
			}
			if spec.Path != "/v1/images/generations" || spec.ContentType != "application/json" || !spec.OriginPath {
				t.Fatalf("wrong endpoint: %#v", spec)
			}
			body := manifestTestBody(t, spec)
			for key, want := range map[string]string{"size": tc.wantSize, "aspect_ratio": tc.wantRatio, "size_tier": tc.wantTier, "quality": tc.wantQuality} {
				value, exists := body[key]
				if want == "" && exists || want != "" && value != want {
					t.Fatalf("%s=%v, want %q", key, value, want)
				}
			}
			if body["model"] != "provider-selected-model" || body["output_format"] != "png" || body["response_format"] != "url" {
				t.Fatalf("body=%#v", body)
			}
		})
	}
}

func TestOneIMGReferenceOrderAndMask(t *testing.T) {
	spec, err := oneIMGAdapter(t).BuildCreate(context.Background(), RequestContext{Request: GenerationRequest{
		Model: "selected-model", Prompt: "keep the same face", ImageCount: 1,
		Images: []MediaReference{
			{DataURL: "data:image/png;base64,Yg==", Order: 2},
			{DataURL: "data:image/png;base64,YQ==", Order: 1},
			{DataURL: "data:image/png;base64,bQ==", Role: "mask", Order: 3},
		},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if spec.Path != "/v1/images/edits" || spec.ContentType != "multipart/form-data" || len(spec.Files) != 3 {
		t.Fatalf("reference request=%#v", spec)
	}
	for i, want := range []struct{ field, data string }{{"image", "data:image/png;base64,YQ=="}, {"image", "data:image/png;base64,Yg=="}, {"mask", "data:image/png;base64,bQ=="}} {
		if spec.Files[i].Name != want.field || spec.Files[i].Reference.DataURL != want.data {
			t.Fatalf("file %d=%#v", i, spec.Files[i])
		}
	}
}

func TestOneIMGResultsPreserveMimeAndErrors(t *testing.T) {
	adapter := oneIMGAdapter(t)
	for _, tc := range []struct{ payload, url, dataURL string }{
		{`{"data":[{"url":"https://cdn.example/image.png","mime_type":"image/png"}]}`, "https://cdn.example/image.png", ""},
		{`{"data":[{"b64_json":"UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA","mime_type":"image/webp"}]}`, "", "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"},
	} {
		result, err := adapter.ParseCreate(context.Background(), []byte(tc.payload))
		if err != nil || result.Status != StatusSucceeded || result.Result == nil || len(result.Result.Images) != 1 {
			t.Fatalf("parse response=%#v, err=%v", result, err)
		}
		image := result.Result.Images[0]
		if image.URL != tc.url || image.DataURL != tc.dataURL {
			t.Fatalf("image=%#v", image)
		}
	}
	result, err := adapter.ParseCreate(context.Background(), []byte(`{"error":{"code":"size_not_enabled","message":"This size tier is unavailable"}}`))
	if err == nil && result.Status != StatusFailed {
		t.Fatalf("upstream error accepted: %#v", result)
	}
}

func TestOneIMGRejectsTooManyReferences(t *testing.T) {
	images := make([]MediaReference, 11)
	for i := range images {
		images[i] = MediaReference{DataURL: "data:image/png;base64,YQ==", Order: i}
	}
	_, err := oneIMGAdapter(t).BuildCreate(context.Background(), RequestContext{Request: GenerationRequest{Model: "selected", Prompt: "x", Images: images}})
	if err == nil {
		t.Fatal("eleven references accepted")
	}
}
