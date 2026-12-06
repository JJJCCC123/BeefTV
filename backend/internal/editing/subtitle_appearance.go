package editing

import (
	"fmt"
	"math"
)

// SubtitleAppearance is saved with the timeline and shared by preview and export.
type SubtitleAppearance struct {
	Preset     string `json:"preset,omitempty"`
	FontFamily string `json:"fontFamily,omitempty"`
	FontSize   int    `json:"fontSize,omitempty"`
	Color      string `json:"color,omitempty"`
	Position   string `json:"position,omitempty"`
}

func normalizeSubtitleAppearance(style SubtitleAppearance) (SubtitleAppearance, error) {
	if style.Preset == "" {
		style.Preset = "outline"
	}
	if style.FontFamily == "" {
		style.FontFamily = "sans-serif"
	}
	if style.Color == "" {
		style.Color = "white"
	}
	if style.Position == "" {
		style.Position = "bottom"
	}
	if style.Preset != "plain" && style.Preset != "outline" && style.Preset != "highlight" ||
		style.FontFamily != "sans-serif" && style.FontFamily != "serif" ||
		style.Color != "white" && style.Color != "yellow" ||
		style.Position != "top" && style.Position != "center" && style.Position != "bottom" ||
		style.FontSize != 0 && (style.FontSize < 12 || style.FontSize > 120) {
		return style, ErrInvalidOutput
	}
	return style, nil
}

func subtitleASSStyle(output Output) string {
	width, height := output.Width, output.Height
	textSize := math.Min(float64(height)/24, float64(width)/18)
	style := SubtitleAppearance{Preset: "outline", FontFamily: "sans-serif", Color: "white", Position: "bottom"}
	if output.SubtitleStyle != nil {
		style = *output.SubtitleStyle
	}
	if style.FontSize > 0 {
		textSize = float64(style.FontSize)
	}
	fontSize := max(1, int(math.Round(textSize*4/3)))
	marginX := max(1, int(math.Round(float64(width)*0.08)))
	marginY := max(1, int(math.Round(float64(height)*0.07)))
	alignment := 2
	if style.Position == "top" {
		alignment = 6
	} else if style.Position == "center" {
		alignment = 10
	}
	// libass force_style writes its internal SSA alignment directly, unlike
	// ASS Style lines, which convert the 1–9 numpad values during parsing.
	font, color := "Arial", "&H00FFFFFF"
	if style.FontFamily == "serif" {
		font = "Times New Roman"
	}
	if style.Color == "yellow" {
		color = "&H006DE6FF"
	}
	outline, border, outlineColor := max(1, textSize/24), 1, "&H00000000"
	if style.Preset == "plain" {
		outline = 0
	}
	if style.Preset == "highlight" {
		border = 3
		outline = textSize * .2
		outlineColor = "&H48000000"
	}
	return fmt.Sprintf("PlayResX=%d,PlayResY=%d,FontName=%s,FontSize=%d,PrimaryColour=%s,OutlineColour=%s,BackColour=&H48000000,BorderStyle=%d,MarginL=%d,MarginR=%d,MarginV=%d,Outline=%.2f,Shadow=0,Alignment=%d,WrapStyle=0",
		width, height, font, fontSize, color, outlineColor, border, marginX, marginX, marginY, outline, alignment)
}
