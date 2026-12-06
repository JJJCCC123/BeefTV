import { join } from 'node:path';
import { importFile } from './shared.mjs';
import { flowFault } from './faults.mjs';

export async function releaseVideoMemory(runtime, modelKey) {
  const model = (await runtime.videoOptions()).models.find(item => item.key === modelKey && item.mode === 'local');
  if (!model) throw flowFault('memory-channel', '请选择已配置的本地视频通道');
  const { config } = await runtime.client.call('business_call', { tool: 'business_get_workspace_model_config' });
  const channel = config.channels?.find(item => item.id === model.channelId && item.enabled);
  if (!channel) throw flowFault('memory-channel', '所选本地通道已停用，请重新读取');
  const { plugins } = await runtime.client.call('business_call', { tool: 'business_get_plugins' });
  const plugin = plugins.find(item => item.status === 'enabled' && item.packageDir
    && item.manifest.contributes?.providers?.some(provider => provider.id === model.protocol));
  const provider = plugin?.manifest.contributes.providers.find(item => item.id === model.protocol);
  if (!provider?.module) throw flowFault('memory-plugin', '本地视频插件不可用，请检查插件安装');
  const adapter = await importFile(join(plugin.packageDir, provider.module));
  if (typeof adapter.releaseMemory !== 'function') throw flowFault('memory-plugin', '本地视频插件需要更新后才能释放显存');
  let released;
  try { released = await adapter.releaseMemory({ config: { baseUrl: channel.baseUrl }, signal: runtime.signal }); }
  catch (error) { throw flowFault('memory-release', `本地引擎释放显存失败${Number.isInteger(error.status) ? `（${error.status}）` : ''}，请检查本地服务连接后重试`); }
  if (!released) throw flowFault('memory-busy', '本地引擎仍有任务运行或排队，请结束后再释放显存');
  return { released: true };
}
