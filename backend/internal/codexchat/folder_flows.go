package codexchat

import (
	"infinite-canvas/backend/internal/folderflow"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

type folderFlowDriver struct {
	service *Service
	task    func(string, string) (*model.Task, error)
}

const folderControlInstructions = ` 用户要求多个文件夹按轮次制作时，使用 folder_workflow_plan 保存每目录与画布的一对一配置，再按用户授权使用 folder_workflow_control 开始。输入目录、每轮数量、轮数、演员名称与脸部参考、音频用途、已跑通的制作步骤或选定技能须明确；缺失时询问，不能替用户发明流程。文件夹按配置顺序轮转，同一轮未处理完不进入下一轮，单条失败保留原任务号，其他条继续。folder_workflow_list/read 查询真实进度，按编号定位失败；不要靠不断发送普通聊天、定时消息或原生目标代替队列。pause只停后续派发；continue-item保留原任务及上下文继续。软件关闭后不运行。`

func (s *Service) ConfigureFolderFlows(store folderflow.Store, owner string, task func(string, string) (*model.Task, error)) {
	s.folderFlows = folderflow.New(store, folderFlowDriver{s, task}, owner)
}
func (s *Service) FolderFlows() (*folderflow.Service, error) {
	if s.folderFlows == nil {
		return nil, kernel.BadAuthRequest("当前环境未启用文件夹制作")
	}
	return s.folderFlows, nil
}
func (d folderFlowDriver) Validate(owner string, folder folderflow.Folder) error {
	if _, err := d.service.scopeKey(owner, folder.CanvasID); err != nil {
		return err
	}
	for _, skill := range folder.Skills {
		if _, err := d.service.resolveSkill(owner, skill); err != nil {
			return err
		}
	}
	return nil
}
func (d folderFlowDriver) Task(owner, id string) (*model.Task, error) { return d.task(owner, id) }
func (d folderFlowDriver) State(owner, canvas, conversation, dispatch string) (folderflow.ChatState, error) {
	session, err := d.service.ConversationSession(owner, canvas, conversation)
	if err != nil {
		return folderflow.ChatState{}, err
	}
	state := folderflow.ChatState{ConversationID: session.ConversationID, Busy: session.Busy, Access: session.Access, GoalActive: session.Goal != nil && session.Goal.Status == "active"}
	for i, message := range session.Messages {
		if message.DispatchID == dispatch && dispatch != "" {
			state.HasDispatch = true
			for _, reply := range session.Messages[i+1:] {
				if reply.Role == "user" {
					break
				}
				if reply.Error != "" {
					state.ReplyError = reply.Error
				}
			}
			break
		}
	}
	return state, nil
}
func (d folderFlowDriver) Send(owner string, folder folderflow.Folder, item folderflow.Item, prompt string) error {
	target, err := d.service.Session(owner, folder.CanvasID)
	if err != nil {
		return err
	}
	if len(target.Messages) == 0 {
		parent, err := d.service.Session(owner, "workspace")
		if err != nil {
			return err
		}
		target.Model, target.ReasoningEffort, target.Skills = parent.Model, parent.ReasoningEffort, parent.Skills
	}
	skills := target.Skills
	if len(folder.Skills) > 0 {
		skills = folder.Skills
	}
	_, err = d.service.Send(owner, Request{Scope: folder.CanvasID, Text: prompt, Model: target.Model, ReasoningEffort: target.ReasoningEffort, Access: target.Access, Skills: skills, dispatchID: item.DispatchID, expectedConversationID: item.ConversationID})
	return err
}
