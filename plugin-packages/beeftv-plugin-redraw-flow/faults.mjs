// Only explicitly authored, local workflow errors cross the child-process boundary.
// Raw SDK, filesystem and upstream diagnostics stay out of the UI response.
export function flowFault(code, message) {
  return Object.assign(new Error(message), { flowCode: code });
}

export function publicFailure(error) {
  return error?.flowCode ? { code: error.flowCode, message: error.message }
    : { code: 'runtime', message: '本地流程未能完成，请查看失败步骤；若尚未开始，请检查技能连接。' };
}
