// Parse the authored output format without changing its descriptions or prefixes.
export function planRules(node) {
  return node?.metadata?.composerContent ?? node?.metadata?.prompt ?? '';
}

function unstyle(text) { return text.replace(/\*\*/g, '').trim(); }
function labelled(text, label, next) {
  const start = new RegExp('(?:^|\\n)\\s*(?:\\*\\*)?' + label + '\\s*[：:]\\s*(?:\\*\\*)?');
  const match = start.exec(text);
  if (!match) throw new Error('资产条目缺少' + label);
  const body = text.slice(match.index + match[0].length);
  const stop = next ? new RegExp('(?:^|\\n)\\s*(?:\\*\\*)?' + next + '\\s*[：:]').exec(body) : null;
  return body.slice(0, stop?.index ?? body.length).replace(/\n\s*---\s*$/, '').trim();
}

export function parseAssets(kind, content) {
  const text = (content ?? '').trim();
  if (!text) throw new Error('提取结果为空');
  if (kind === 'character') {
    const value = JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    if (!Array.isArray(value)) throw new Error('人物提取结果须为 JSON 数组');
    return value.map(item => {
      const name = item.name ?? item['姓名'], body = item.description ?? item['提示词'];
      if (typeof name !== 'string' || !name.trim() || typeof body !== 'string' || !body.trim()) {
        throw new Error('人物条目缺少名字或形象描述');
      }
      const aliases = item.aliases ?? item['别名'] ?? [];
      return { name: name.trim(), body,
        aliases: Array.isArray(aliases) ? aliases : String(aliases).split(/[,，、]/).map(s => s.trim()).filter(Boolean) };
    });
  }
  const pattern = kind === 'scene' ? /^\s*【(?:切场景\s*\d+|覆盖复核)】\s*$/gm : /^\s*【([^】\n]+)】\s*$/gm;
  const sections = [...text.matchAll(pattern)];
  const matches = sections.map((match, index) => ({ match, end: sections[index + 1]?.index ?? text.length }))
    .filter(({ match }) => match[0].trim() !== '【覆盖复核】');
  if (!matches.length) {
    if (/(?:暂无|没有|无需|未识别出|共识别出\s*0\s*个).{0,8}(?:道具|场景)|(?:道具|场景).{0,4}[:：]\s*0/.test(text)) return [];
    throw new Error('无法识别' + (kind === 'scene' ? '场景' : '道具') + '清单格式');
  }
  // Repeated scene names are separate entries, identified by their array index.
  return matches.map(({ match, end }) => {
    const block = text.slice(match.index + match[0].length, end).trim();
    const name = kind === 'scene' ? unstyle(labelled(block, '场景名称').split('\n')[0]) : match[1].trim();
    const positive = labelled(block, kind === 'scene' ? '图片生成提示词' : '道具提示词', kind === 'scene' ? '负面提示词' : '负面词');
    const negative = labelled(block, kind === 'scene' ? '负面提示词' : '负面词');
    if (!name || !positive || !negative) throw new Error('资产提示词不完整：' + name);
    return { name, body: positive + '\n\n' + (kind === 'scene' ? '负面提示词：' : '负面词：') + '\n' + negative };
  });
}

export function composeAssets(kind, items, rules) {
  const prefix = kind === 'prop' ? '' : rules;
  return items.map(item => ({ name: item.name, prompt: [prefix, item.body].filter(Boolean).join('\n\n') }));
}

export function parseAuthoredPlan(content, assets) {
  const text = content ?? '';
  const matches = [...text.matchAll(/^\s*(?:##\s*图片节点\s*\d+\s*[：:]([^\n]+)|【\d+\s+([^】\n]+)】)\s*$/gm)];
  if (matches.length !== assets.length || !matches.length) return null;
  const items = matches.map((match, index) => ({ name: (match[1] ?? match[2]).trim(),
    prompt: unstyle(text.slice(match.index + match[0].length, matches[index + 1]?.index ?? text.length))
      .replace(/^图片生成提示词\s*[：:]\s*/, '').trim() }));
  if (items.some((item, index) => item.name !== assets[index].name || !item.prompt)) return null;
  return items;
}
