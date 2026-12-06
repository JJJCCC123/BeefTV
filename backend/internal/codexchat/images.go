package codexchat

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	_ "golang.org/x/image/webp"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"infinite-canvas/backend/internal/kernel"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

type Image struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

var imageID = regexp.MustCompile(`^[a-f0-9]{32}\.(png|jpeg|gif|webp)$`)

func (s *Service) imagePath(key, id string) (string, error) {
	if !imageID.MatchString(id) {
		return "", kernel.BadAuthRequest("图片标识无效")
	}
	path := filepath.Join(s.root, "images", key, id)
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return "", kernel.BadAuthRequest("图片不可读取，请重新添加")
	}
	return path, nil
}
func (s *Service) resolveImages(owner, scope string, ids []string) ([]Image, error) {
	key, err := s.scopeKey(owner, scope)
	if err != nil {
		return nil, err
	}
	if len(ids) > 8 {
		return nil, kernel.BadAuthRequest("每条消息最多添加 8 张图片")
	}
	result := []Image{}
	for _, id := range ids {
		if _, err := s.imagePath(key, id); err != nil {
			return nil, err
		}
		result = append(result, Image{ID: id, Name: "图片"})
	}
	return result, nil
}
func (s *Service) UploadImage(owner, scope, name string, reader io.Reader) (Image, error) {
	key, err := s.scopeKey(owner, scope)
	if err != nil {
		return Image{}, err
	}
	data, err := io.ReadAll(io.LimitReader(reader, 20<<20+1))
	if err != nil {
		return Image{}, err
	}
	if len(data) > 20<<20 {
		return Image{}, kernel.BadAuthRequest("图片超过 20 MB")
	}
	_, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return Image{}, kernel.BadAuthRequest("请选择 PNG、JPEG、GIF 或 WebP 图片")
	}
	id := make([]byte, 16)
	if _, err := rand.Read(id); err != nil {
		return Image{}, err
	}
	result := Image{ID: hex.EncodeToString(id) + "." + format, Name: filepath.Base(strings.ReplaceAll(name, "\\", "/"))}
	dir := filepath.Join(s.root, "images", key)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return Image{}, err
	}
	if err := os.WriteFile(filepath.Join(dir, result.ID), data, 0600); err != nil {
		return Image{}, err
	}
	return result, nil
}
func (s *Service) ReadImage(owner, scope, id string) (string, error) {
	key, err := s.scopeKey(owner, scope)
	if err != nil {
		return "", err
	}
	return s.imagePath(key, id)
}
