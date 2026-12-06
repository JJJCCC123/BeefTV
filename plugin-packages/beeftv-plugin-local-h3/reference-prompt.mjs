// These are the same sorted lists that the media loader receives.
export function referencePrompt(prompt, images, audios, { videos = [], audioAliases = false } = {}) {
  const labels = new Map();
  for (const [kind, items] of [['Picture', images], ['Audio', audios], ['Video', videos]]) {
    for (const [index, item] of items.entries()) {
      if (!item.id) continue;
      if (labels.has(item.id)) throw new Error('H3 参考素材身份重复，请核对连线');
      const frame = { first_frame: '首帧画面', last_frame: '尾帧画面' }[item.role];
      labels.set(item.id, frame || (kind === 'Audio' && audioAliases ? `@音频${index + 1}` : `<${kind} ${index + 1}>`));
    }
  }
  // A draft's numbered table follows its declared canvas order. The host may
  // reorder hydrated media, so translate through identity instead of position.
  const declaration = prompt.match(/^参考资产：([^\r\n]*)/m)?.[1];
  const declaredIds = declaration ? [...declaration.matchAll(/@\[node:([^\]]+)\]/g)].map(match => match[1]) : [];
  const result = prompt.replace(/@\[node:([^\]]+)\]/g, (_token, id) => {
    const label = labels.get(id);
    if (!label) throw new Error('H3 提示词引用了本次未提交的素材，请核对本段连线');
    return label;
  }).replace(/【(?:参考资产顺序|逐镜参考对应)】[\s\S]*?(?=\n【|$)/g,
    section => section.replace(/参考(\d+)/g, (_token, number) => {
      if (!declaredIds.length) return `<Picture ${number}>`;
      const label = labels.get(declaredIds[Number(number) - 1]);
      if (!label?.startsWith('<Picture ')) throw new Error('H3 拆段参考编号没有对应图片，请核对本段引用');
      return label;
    }));
  for (const match of result.matchAll(/<(Picture|Audio|Video) (\d+)>/g)) {
    const items = { Picture: images, Audio: audios, Video: videos }[match[1]];
    if (Number(match[2]) < 1 || Number(match[2]) > items.length) {
      throw new Error(`H3 提示词中的 ${match[0]} 没有对应参考素材`);
    }
  }
  return result;
}
