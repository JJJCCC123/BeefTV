package editing

import (
	"bytes"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestRenderFFmpegSubtitleAppearanceMovesAndColorsActualText(t *testing.T) {
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg required")
	}
	dir := t.TempDir()
	run := func(args ...string) []byte {
		t.Helper()
		cmd := exec.Command(ffmpeg, args...)
		cmd.Dir = dir
		data, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("ffmpeg: %v: %s", err, data)
		}
		return data
	}
	run("-v", "error", "-y", "-f", "lavfi", "-i", "color=c=blue:s=320x180:r=24:d=1", "-an", "source.mp4")
	for band, position := range []string{"top", "center", "bottom"} {
		t.Run(position, func(t *testing.T) {
			project := Project{Version: 2, Output: &Options{Width: 320, Height: 180, FPS: 24,
				SubtitleStyle: &SubtitleAppearance{Preset: "plain", FontSize: 24, Color: "yellow", Position: position}},
				Tracks: []Track{{ID: "v"}, {ID: "s"}}, Clips: []Clip{
					clip("v1", KindVideo, "v", 0, 1000, "resource:video"),
					{ID: "s1", Kind: KindSubtitle, TrackID: "s", DurationMs: 1000, Text: "Subtitle"}}}
			plan, err := Compile(project, nil, Options{})
			if err != nil {
				t.Fatal(err)
			}
			if err := ApplySourceFacts(plan, map[string]SourceFacts{"video": {HasVideo: true, HasAudio: false, DurationMs: 1000}}); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dir, SubtitleFileName), []byte(plan.SubtitleSRT), 0600); err != nil {
				t.Fatal(err)
			}
			run(BuildFFmpegArgs(*plan, map[string]string{"video": "source.mp4"}, "output.mp4")...)
			cmd := exec.Command(ffmpeg, "-v", "error", "-ss", "0.5", "-i", filepath.Join(dir, "output.mp4"), "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-")
			pixels, err := cmd.Output()
			if err != nil {
				t.Fatal(err)
			}
			frame, err := png.Decode(bytes.NewReader(pixels))
			if err != nil {
				t.Fatal(err)
			}
			bands, minX, maxX := [3]int{}, 320, 0
			for y := 0; y < 180; y++ {
				for x := 0; x < 320; x++ {
					r, g, b, _ := frame.At(x, y).RGBA()
					if r > 160*257 && g > 140*257 && b < 160*257 {
						bands[y/60]++
						minX, maxX = min(minX, x), max(maxX, x)
					}
				}
			}
			if bands[band] < 50 || bands[(band+1)%3]+bands[(band+2)%3] > 10 || minX < 80 || maxX > 240 {
				if artifacts := os.Getenv("EDITING_RENDER_ARTIFACTS"); artifacts != "" {
					if err := os.MkdirAll(artifacts, 0700); err == nil {
						_ = os.WriteFile(filepath.Join(artifacts, "subtitle-"+position+".png"), pixels, 0600)
					}
				}
				t.Fatalf("yellow captions missing or misplaced: bands=%v x=%d..%d", bands, minX, maxX)
			}
		})
	}
}

func TestSubtitleAppearanceSurvivesCompilationAndControlsNativeExport(t *testing.T) {
	appearance := &SubtitleAppearance{Preset: "plain", FontSize: 42, FontFamily: "serif", Color: "yellow", Position: "top"}
	project := Project{Version: 2, Output: &Options{SubtitleStyle: appearance},
		Tracks: []Track{{ID: "v", Kind: KindVideo}, {ID: "s", Kind: KindSubtitle}},
		Clips: []Clip{clip("v1", KindVideo, "v", 0, 2000, "resource:video"),
			{ID: "s1", Kind: KindSubtitle, TrackID: "s", DurationMs: 1000, Text: "字幕示例"}}}
	plan, err := Compile(project, nil, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Output.SubtitleStyle == nil || *plan.Output.SubtitleStyle != *appearance {
		t.Fatalf("lost appearance: %+v", plan.Output)
	}
	args := strings.Join(BuildFFmpegArgs(*plan, map[string]string{"video": "video.mp4"}, "result.mp4"), " ")
	for _, want := range []string{"FontName=Times New Roman", "FontSize=56", "PrimaryColour=&H006DE6FF", "Outline=0.00", "Alignment=6"} {
		if !strings.Contains(args, want) {
			t.Fatalf("missing %s in export: %s", want, args)
		}
	}
	appearance.Preset = "highlight"
	appearance.Position = "center"
	plan, err = Compile(project, nil, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if style := subtitleASSStyle(plan.Output); !strings.Contains(style, "BorderStyle=3") || !strings.Contains(style, "Alignment=10") {
		t.Fatalf("wrong highlighted appearance: %s", style)
	}
}

func TestSubtitleAppearanceRejectsInvalidExportValues(t *testing.T) {
	for _, style := range []SubtitleAppearance{{FontSize: 121}, {Color: "filter,inject"}, {Position: "offscreen"}, {Preset: "unknown"}, {FontFamily: "arbitrary-font"}} {
		if _, err := NormalizeOptions(Options{SubtitleStyle: &style}); err == nil {
			t.Fatalf("accepted invalid style: %+v", style)
		}
	}
}
