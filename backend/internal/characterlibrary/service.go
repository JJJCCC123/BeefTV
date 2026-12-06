package characterlibrary

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

type Entry struct {
	ID        string   `json:"id"`
	Title     string   `json:"title"`
	Topics    []string `json:"topics"`
	Styles    []string `json:"styles"`
	Group     string   `json:"group"`
	Secondary string   `json:"secondary,omitempty"`
	Themes    []string `json:"themes"`
	Source    string   `json:"source,omitempty"`
	Kind      string   `json:"kind,omitempty"`
	Status    string   `json:"status,omitempty"`
	Links     []Link   `json:"links"`
	Body      string   `json:"body,omitempty"`
	Negative  string   `json:"negative,omitempty"`
	Use       string   `json:"use,omitempty"`
	Input     string   `json:"input,omitempty"`
	Output    string   `json:"output,omitempty"`
	Note      string   `json:"note,omitempty"`
	Preview   string   `json:"preview,omitempty"`
	Cover     string   `json:"cover,omitempty"`
	Images    []string `json:"images"`
}
type Link struct {
	Label string `json:"label"`
	Path  string `json:"path"`
}

type catalog struct {
	Entries []Entry           `json:"entries"`
	Schemes []Entry           `json:"schemes"`
	Media   map[string]string `json:"media"`
}

type Service struct {
	repo     *repository.Repository
	mu       sync.Mutex
	path     string
	modified time.Time
	size     int64
	cached   *catalog
}

func New(db *gorm.DB) *Service        { return &Service{repo: repository.New(db)} }
func settingKey(userID string) string { return "character_library_catalog_" + userID }

func (s *Service) Config(userID string) (string, error) {
	row, err := s.repo.LookupSystemSetting(settingKey(userID))
	if err != nil || row == nil {
		return "", err
	}
	var path string
	err = json.Unmarshal([]byte(row.ValueJSON), &path)
	return path, err
}

func (s *Service) Configure(userID, path string) error {
	if strings.TrimSpace(userID) == "" {
		return kernel.Forbidden("缺少工作区身份")
	}
	path = strings.TrimSpace(path)
	if !filepath.IsAbs(path) {
		return kernel.BadAuthRequest("请填写角色库 catalog.json 的完整路径")
	}
	path, err := filepath.EvalSymlinks(path)
	if err != nil {
		return kernel.BadAuthRequest("角色库目录文件不存在或不可读取")
	}
	if _, err := s.load(path); err != nil {
		return err
	}
	value, _ := json.Marshal(path)
	return s.repo.SaveSystemSetting(&model.SystemSetting{Key: settingKey(userID), ValueJSON: string(value)})
}

func (s *Service) load(path string) (*catalog, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, kernel.BadAuthRequest("角色库不可读取，请检查原目录是否可用")
	}
	if !info.Mode().IsRegular() || info.Size() > 100<<20 {
		return nil, kernel.BadAuthRequest("角色库目录文件格式或大小无效")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.path == path && s.modified.Equal(info.ModTime()) && s.size == info.Size() && s.cached != nil {
		return s.cached, nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, kernel.BadAuthRequest("读取角色库失败")
	}
	var result catalog
	if err := json.Unmarshal(data, &result); err != nil || (result.Entries == nil && result.Schemes == nil) {
		return nil, kernel.BadAuthRequest("角色库 JSON 格式无效，需包含 entries 或 schemes")
	}
	s.path, s.modified, s.size, s.cached = path, info.ModTime(), info.Size(), &result
	return &result, nil
}

func (s *Service) current(userID string) (*catalog, string, error) {
	path, err := s.Config(userID)
	if err != nil {
		return nil, "", err
	}
	if path == "" {
		return nil, "", kernel.BadAuthRequest("请先连接现有角色库目录")
	}
	data, err := s.load(path)
	return data, path, err
}

type Query struct {
	Section, Search, Topic, Style   string
	Group, Secondary, Theme, Source string
	Page, PageSize                  int
}
type Page struct {
	Items    []Entry  `json:"items"`
	Total    int      `json:"total"`
	Page     int      `json:"page"`
	PageSize int      `json:"pageSize"`
	Topics   []string `json:"topics"`
	Styles   []string `json:"styles"`
	Facets   Facets   `json:"facets"`
}

func entriesFor(data *catalog, section string) ([]Entry, error) {
	switch section {
	case "", "entries":
		return data.Entries, nil
	case "schemes":
		return data.Schemes, nil
	default:
		return nil, kernel.BadAuthRequest("未知角色库分类")
	}
}

func contains(values []string, value string) bool {
	for _, item := range values {
		if item == value {
			return true
		}
	}
	return false
}

func mediaID(value string) string {
	parsed, err := url.Parse(value)
	if err != nil {
		return ""
	}
	id := parsed.Query().Get("id")
	if len(id) != 64 || strings.Trim(id, "0123456789abcdef") != "" {
		return ""
	}
	return id
}

func publicEntry(entry Entry) Entry {
	if entry.Themes == nil {
		entry.Themes = []string{}
	}
	if entry.Links == nil {
		entry.Links = []Link{}
	}
	if entry.Topics == nil {
		entry.Topics = []string{}
	}
	if entry.Styles == nil {
		entry.Styles = []string{}
	}
	entry.Preview, entry.Cover = mediaID(entry.Preview), mediaID(entry.Cover)
	images := []string{}
	for _, image := range entry.Images {
		if id := mediaID(image); id != "" {
			images = append(images, id)
		}
	}
	entry.Images = images
	return entry
}

func (s *Service) List(userID string, query Query) (*Page, error) {
	data, _, err := s.current(userID)
	if err != nil {
		return nil, err
	}
	entries, err := entriesFor(data, query.Section)
	if err != nil {
		return nil, err
	}
	if query.Page < 1 {
		query.Page = 1
	}
	if query.PageSize < 1 {
		query.PageSize = 24
	}
	if query.PageSize > 100 {
		query.PageSize = 100
	}
	result := &Page{Items: []Entry{}, Page: query.Page, PageSize: query.PageSize, Topics: []string{}, Styles: []string{}}
	result.Facets = makeFacets(entries, query)
	topics, styles := map[string]bool{}, map[string]bool{}
	needle := strings.ToLower(strings.TrimSpace(query.Search))
	start := (query.Page - 1) * query.PageSize
	for _, entry := range entries {
		if !matchesClassification(entry, query) {
			continue
		}
		for _, topic := range entry.Topics {
			topics[topic] = true
		}
		for _, style := range entry.Styles {
			styles[style] = true
		}
		if query.Topic != "" && !contains(entry.Topics, query.Topic) {
			continue
		}
		if query.Style != "" && !contains(entry.Styles, query.Style) {
			continue
		}
		if needle != "" && !strings.Contains(strings.ToLower(entry.Title+"\n"+entry.Body+"\n"+entry.Negative+"\n"+entry.Use+"\n"+entry.Source+"\n"+entry.Secondary+"\n"+strings.Join(entry.Themes, " ")+"\n"+strings.Join(entry.Topics, " ")+"\n"+strings.Join(entry.Styles, " ")), needle) {
			continue
		}
		if result.Total >= start && len(result.Items) < query.PageSize {
			item := publicEntry(entry)
			item.Body, item.Negative, item.Note, item.Input, item.Output = "", "", "", "", ""
			result.Items = append(result.Items, item)
		}
		result.Total++
	}
	for topic := range topics {
		result.Topics = append(result.Topics, topic)
	}
	for style := range styles {
		result.Styles = append(result.Styles, style)
	}
	sort.Strings(result.Topics)
	sort.Strings(result.Styles)
	return result, nil
}

func (s *Service) Detail(userID, section, id string) (*Entry, error) {
	data, _, err := s.current(userID)
	if err != nil {
		return nil, err
	}
	entries, err := entriesFor(data, section)
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		if entry.ID == id {
			item := publicEntry(entry)
			return &item, nil
		}
	}
	return nil, kernel.NotFound("角色库条目不存在")
}

// Media resolves only catalog IDs inside the selected library's media directory.
func (s *Service) Media(userID, id string) (string, error) {
	data, catalogPath, err := s.current(userID)
	if err != nil {
		return "", err
	}
	if len(id) != 64 || strings.Trim(id, "0123456789abcdef") != "" {
		return "", kernel.BadAuthRequest("图片标识无效")
	}
	path, ok := data.Media[id]
	if !ok {
		return "", kernel.NotFound("角色库图片不存在")
	}
	root, err := filepath.EvalSymlinks(filepath.Join(filepath.Dir(catalogPath), "media"))
	if err != nil {
		return "", kernel.NotFound("角色库图片目录不可用")
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", kernel.NotFound("角色库原图不可用")
	}
	rel, err := filepath.Rel(root, resolved)
	if err != nil || rel == ".." || filepath.IsAbs(rel) || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", kernel.Forbidden("图片路径超出角色库范围")
	}
	switch strings.ToLower(filepath.Ext(resolved)) {
	case ".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif":
	default:
		return "", kernel.BadAuthRequest("角色库文件不是支持的图片")
	}
	return resolved, nil
}
